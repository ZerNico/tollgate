import type { Frame, Locator, Page } from "playwright-core"
import { Context, Duration, Effect, Layer } from "effect"
import { Browser } from "../browser.ts"
import { type Answer, type Challenge, pngSize } from "../challenge.ts"
import { Runs } from "../runs.ts"
import { Settings } from "../settings.ts"
import { SolveError, type SolveRequest, type Solution } from "../solve.ts"
import { Vision } from "../vision.ts"

/** Rounds before giving up (hCaptcha usually asks one to three). */
const MAX_ROUNDS = 8

const pause = (ms: number) => Effect.sleep(Duration.millis(ms))

/** Runs a Playwright call, as an unsolvable-captcha failure if it throws. */
const pw = <A>(what: string, f: () => Promise<A>) =>
  Effect.tryPromise({
    try: f,
    catch: (cause) => new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: `${what} failed`, cause }),
  })

/**
 * The page served at the caller's URL instead of the real one: just the widget for its sitekey.
 * On the real origin it passes hCaptcha's host check, without the site's own scripts or banners.
 */
const widgetPage = (request: SolveRequest, lang: string): string => `<!doctype html>
<html><head><meta charset="utf-8"><title>${new URL(request.websiteURL).host}</title></head>
<body style="margin:24px"><div id="w"></div>
<script>
// Results go into the DOM: Camoucat evaluates in an isolated world that can't see page globals.
var tg = function (k, v) { document.body.setAttribute("data-tg-" + k, v); };
window.tgLoad = function () {
  var options = {
    sitekey: ${JSON.stringify(request.websiteKey)},
    callback: function (t) { tg("token", t); },
    "error-callback": function (e) { tg("error", String(e)); },
    "expired-callback": function () { tg("error", "expired"); }
  };
  if (${request.invisible}) options.size = "invisible";
  var id = hcaptcha.render("w", options);
  var rqdata = ${JSON.stringify(request.rqdata ?? null)};
  if (rqdata) hcaptcha.setData(id, { rqdata: rqdata });
  if (${request.invisible}) hcaptcha.execute(id);
  tg("ready", "1");
};
</script>
<script src="https://js.hcaptcha.com/1/api.js?onload=tgLoad&render=explicit&hl=${lang}" async defer></script>
</body></html>`

const state = (page: Page) =>
  pw("reading the widget state", () =>
    page.evaluate(() => ({
      token: document.body.getAttribute("data-tg-token"),
      error: document.body.getAttribute("data-tg-error"),
    })),
  )

/** The challenge frame while it is shown on screen. */
const shownChallenge = (page: Page) =>
  Effect.gen(function* () {
    for (const element of yield* pw("finding frames", () => page.$$("iframe[src*='frame=challenge']"))) {
      const box = yield* pw("measuring the challenge", () => element.boundingBox())
      if (box && box.y >= 0 && box.width > 100) {
        const frame = yield* pw("opening the challenge", () => element.contentFrame())
        if (frame) return frame
      }
    }
    return undefined
  })

/** A rectangle in page (viewport) coordinates. */
interface Area {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const boxOf = (what: string, locator: Locator) =>
  Effect.flatMap(pw(`measuring ${what}`, () => locator.boundingBox()), (box) =>
    box ? Effect.succeed(box) : Effect.fail(new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: `${what} has no box` })))

/** A blank screenshot (the canvas not drawn yet) compresses to a few KB, a drawn one to 100 KB+. */
const DRAWN_BYTES = 8_000

/**
 * The image of `area`, once hCaptcha has drawn it: retaken for a few seconds while it is still
 * blank.
 */
const drawnImage = (page: Page, area: Area) =>
  Effect.gen(function* () {
    let image = new Uint8Array()
    for (let attempt = 0; attempt < 10; attempt++) {
      image = new Uint8Array(yield* pw("taking the challenge image", () => page.screenshot({ type: "png", clip: area })))
      if (image.byteLength >= DRAWN_BYTES) break
      yield* pause(500)
    }
    return image
  })

/**
 * Reads the round on screen into a [`Challenge`], with the page area its image shows.
 *
 * A canvas round is cut off below hCaptcha's instruction banner, which goes in as text only. A grid
 * round keeps the banner: it can hold the reference object the instruction compares the tiles to,
 * and tiles are clicked by element, so the image's layout doesn't matter there. Only visible tiles
 * count, since hCaptcha keeps an earlier grid round's tiles hidden in the frame.
 */
const read = (page: Page, frame: Frame) =>
  Effect.gen(function* () {
    const instruction = (yield* pw("reading the instruction", () =>
      frame.locator(".challenge-prompt, .prompt-text").first().innerText({ timeout: 5000 }),
    )).trim().split("\n")[0] ?? ""
    const tiles = frame.locator(".task-image:visible")
    const tileCount = yield* pw("counting tiles", () => tiles.count())
    let area: Area
    if (tileCount >= 2) {
      const grid = yield* boxOf("the tile grid", frame.locator(".task-grid:visible").first())
      const header = yield* boxOf("the instruction banner", frame.locator(".challenge-header").first()).pipe(Effect.option)
      const top = header._tag === "Some" ? Math.min(header.value.y, grid.y) : grid.y
      area = { x: grid.x, y: top, width: grid.width, height: grid.y + grid.height - top }
    } else {
      const canvas = yield* boxOf("the canvas", frame.locator(".challenge-view canvas, canvas").first())
      const header = yield* boxOf("the instruction banner", frame.locator(".challenge-header").first()).pipe(Effect.option)
      const top = header._tag === "Some" ? Math.min(Math.max(header.value.y + header.value.height, canvas.y), canvas.y + canvas.height - 50) : canvas.y
      area = { x: canvas.x, y: top, width: canvas.width, height: canvas.y + canvas.height - top }
    }
    const image = yield* drawnImage(page, area)
    const { width, height } = pngSize(image)
    const challenge: Challenge = {
      instruction,
      image,
      width,
      height,
      layout: tileCount >= 2 ? { _tag: "grid", tiles: tileCount } : { _tag: "canvas" },
    }
    return { challenge, area, tiles }
  })

/** Carries out `answer` with the mouse, with image pixels mapped onto `area`. */
const apply = (page: Page, answer: Answer, challenge: Challenge, area: Area, tiles: Locator) =>
  Effect.gen(function* () {
    if (answer.kind === "grid") {
      for (const index of answer.tiles) {
        yield* pw(`clicking tile ${index}`, () => tiles.nth(index).click({ timeout: 5000 }))
        yield* pause(250 + Math.random() * 350)
      }
      return
    }
    const scale = challenge.width / area.width
    const toPage = (p: { x: number; y: number }) => ({ x: area.x + p.x / scale, y: area.y + p.y / scale })
    if (answer.kind === "points") {
      for (const point of answer.points) {
        const at = toPage(point)
        yield* pw("clicking", () => page.mouse.click(at.x, at.y))
        yield* pause(300 + Math.random() * 400)
      }
    } else {
      for (const move of answer.moves) {
        const from = toPage(move.from)
        const to = toPage(move.to)
        yield* pw("dragging", async () => {
          await page.mouse.move(from.x, from.y)
          await page.mouse.down()
          await page.mouse.move(to.x, to.y, { steps: 20 })
          await page.mouse.up()
        })
        yield* pause(400)
      }
    }
  })

/** Presses the round's submit button (Next / Verify). */
const submit = (frame: Frame) =>
  pw("submitting", () => frame.locator(".button-submit").first().click({ timeout: 5000 }))

/** Solves hCaptcha: the widget on the caller's origin, each round read, answered and submitted. */
export class HCaptcha extends Context.Service<HCaptcha, {
  readonly solve: (request: SolveRequest) => Effect.Effect<Solution, SolveError>
}>()("tollgate/HCaptcha") {
  static readonly layer = Layer.effect(HCaptcha, Effect.gen(function* () {
    const browser = yield* Browser
    const vision = yield* Vision
    const runs = yield* Runs
    const settings = yield* Settings
    const lang = settings.locale.split("-")[0] ?? "en"

    const solve = Effect.fn("HCaptcha.solve")(function* (request: SolveRequest) {
      const page = yield* browser.page(request.proxy).pipe(
        Effect.mapError((e) => new SolveError({ code: "ERROR_PROXY_CONNECT_REFUSED", message: e.message, cause: e })),
      )
      const target = new URL(request.websiteURL)
      yield* pw("routing the page", () =>
        page.route((url) => url.origin === target.origin && url.pathname === target.pathname, (route) =>
          route.request().resourceType() === "document"
            ? route.fulfill({ contentType: "text/html", body: widgetPage(request, lang) })
            : route.continue()),
      )
      yield* pw("opening the page", () => page.goto(request.websiteURL, { waitUntil: "load", timeout: 45_000 }))
      const opened = yield* pw("reading the page", () => page.evaluate(() => ({ title: document.title, url: location.href, widget: document.body.getAttribute("data-tg-ready") === "1" })))
      yield* Effect.logInfo("page opened", opened)
      const pageShot = yield* pw("screenshot", () => page.screenshot({ type: "png" })).pipe(Effect.option)
      if (pageShot._tag === "Some") yield* runs.save(request.taskId, "0-page.png", new Uint8Array(pageShot.value))

      if (!request.invisible) {
        const checkbox = page.frameLocator("iframe[src*='frame=checkbox']").first().locator("#checkbox")
        yield* pw("waiting for the checkbox", () => checkbox.waitFor({ timeout: 30_000 }))
        yield* pause(800 + Math.random() * 700)
        yield* pw("clicking the checkbox", () => checkbox.click())
      }

      let round = 0
      while (true) {
        yield* pause(2000)
        const now = yield* state(page)
        if (now.token) break
        if (now.error) {
          return yield* new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: `hCaptcha: ${now.error}` })
        }
        const frame = yield* shownChallenge(page)
        if (!frame) continue
        round += 1
        if (round > MAX_ROUNDS) {
          return yield* new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: `no token after ${MAX_ROUNDS} rounds` })
        }
        yield* pause(600)
        // The challenge can close or reload between the check and the read: look again next turn.
        const reading = yield* read(page, frame).pipe(Effect.result)
        if (reading._tag === "Failure") {
          yield* Effect.logInfo("hcaptcha round not readable, looking again", { taskId: request.taskId, round, why: reading.failure.message })
          continue
        }
        const { challenge, area, tiles } = reading.success
        yield* Effect.logInfo("hcaptcha round", { taskId: request.taskId, round, instruction: challenge.instruction, layout: challenge.layout._tag })
        yield* runs.save(request.taskId, `${round}-challenge.png`, challenge.image)
        const answer = yield* vision.answer(challenge).pipe(
          Effect.mapError((e) => new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: e.message, cause: e })),
        )
        yield* runs.save(request.taskId, `${round}-answer.json`, JSON.stringify({ instruction: challenge.instruction, answer }, null, 2))
        yield* apply(page, answer, challenge, area, tiles)
        yield* pause(500)
        const shot = yield* pw("screenshot", () => page.screenshot({ type: "png", clip: area })).pipe(Effect.option)
        if (shot._tag === "Some") yield* runs.save(request.taskId, `${round}-clicked.png`, new Uint8Array(shot.value))
        yield* submit(frame)
      }

      const { token } = yield* state(page)
      const userAgent = yield* pw("reading the user agent", () => page.evaluate(() => navigator.userAgent))
      yield* Effect.logInfo("hcaptcha solved", { taskId: request.taskId, rounds: round })
      return { token: token!, userAgent }
    }, Effect.scoped)

    return { solve }
  }))
}
