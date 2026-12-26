import type { Frame, Locator, Page } from "playwright-core"
import { Context, Duration, Effect, Layer } from "effect"
import { Browser } from "../browser.ts"
import { type Answer, type Challenge, pictureChange, pngSize, problemWith } from "../challenge.ts"
import { Runs } from "../runs.ts"
import { Settings } from "../settings.ts"
import { SolveError, type SolveRequest, type Solution } from "../solve.ts"
import { Vision } from "../vision.ts"

/** Rounds before giving up (hCaptcha usually asks one to three). */
const MAX_ROUNDS = 8

const pause = (ms: number) => Effect.sleep(Duration.millis(ms))

/** The first line of an error's message, to say why a step failed. */
const reason = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).split("\n")[0]?.slice(0, 200) ?? ""

/** Runs a Playwright call, as an unsolvable-captcha failure (with its reason) if it throws. */
const pw = <A>(what: string, f: () => Promise<A>) =>
  Effect.tryPromise({
    try: f,
    catch: (cause) =>
      new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: `${what} failed: ${reason(cause)}`, cause }),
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

/** Times the widget page is opened before giving up on it. */
const OPEN_ATTEMPTS = 3

const checkboxOf = (page: Page) => page.frameLocator("iframe[src*='frame=checkbox']").first().locator("#checkbox")

/**
 * Opens the widget page and waits until the widget can be used. hCaptcha's script or its frame
 * sometimes doesn't load, and waiting longer doesn't bring it back, so the page is opened again.
 * What didn't load goes into the log, without query strings.
 */
export const widgetOpener = (lang: string) =>
  Effect.fnUntraced(function* (page: Page, request: SolveRequest, save: (name: string, data: Uint8Array) => Effect.Effect<void>) {
    const target = new URL(request.websiteURL)
    yield* pw("routing the page", () =>
      page.route((url) => url.origin === target.origin && url.pathname === target.pathname, (route) =>
        route.request().resourceType() === "document"
          ? route.fulfill({ contentType: "text/html", body: widgetPage(request, lang) })
          : route.continue()),
    )
    let problems: Array<string> = []
    const note = (url: string, what: string) => {
      const { host, pathname } = new URL(url)
      problems.push(`${host}${pathname} ${what}`)
    }
    page.on("requestfailed", (r) => note(r.url(), r.failure()?.errorText ?? "failed"))
    page.on("response", (r) => {
      if (r.status() >= 400) note(r.url(), String(r.status()))
    })

    const open = Effect.gen(function* () {
      yield* pw("opening the page", () => page.goto(request.websiteURL, { waitUntil: "load", timeout: 30_000 }))
      // The load event waits for hCaptcha's script, which calls back at once or shortly after it.
      yield* pw("waiting for hCaptcha's script", () =>
        page.locator("body[data-tg-ready]").waitFor({ state: "attached", timeout: 5000 }))
      if (!request.invisible) yield* pw("waiting for the checkbox", () => checkboxOf(page).waitFor({ timeout: 20_000 }))
    })

    for (let attempt = 1; ; attempt++) {
      problems = []
      const opened = yield* open.pipe(Effect.result)
      if (opened._tag === "Success") return
      const last = attempt === OPEN_ATTEMPTS
      yield* Effect.logWarning(last ? "widget did not load" : "widget did not load, opening the page again").pipe(
        Effect.annotateLogs({ attempt, why: opened.failure.message, failedRequests: problems.slice(0, 5).join(", ") || "none" }),
      )
      const shot = yield* pw("screenshot", () => page.screenshot({ type: "png", timeout: 5000 })).pipe(Effect.option)
      if (shot._tag === "Some") yield* save(`0-not-loaded-${attempt}.png`, new Uint8Array(shot.value))
      if (last) return yield* opened.failure
      yield* pause(1000)
      // Opening a URL with a fragment again only moves within the page, so leave the page first.
      yield* pw("leaving the page", () => page.goto("about:blank", { timeout: 5000 })).pipe(Effect.ignore)
    }
  })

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
const drawnImage = (page: Page, area: Area, minBytes = DRAWN_BYTES) =>
  Effect.gen(function* () {
    let image = new Uint8Array()
    for (let attempt = 0; attempt < 10; attempt++) {
      image = new Uint8Array(yield* pw("taking the challenge image", () => page.screenshot({ type: "png", clip: area })))
      if (image.byteLength >= minBytes) break
      yield* pause(500)
    }
    return image
  })

/**
 * The reference picture in the instruction banner, if there is one, in page coordinates: the
 * largest image, canvas or background image in `.challenge-header`.
 */
const referenceArea = (page: Page, frame: Frame) =>
  Effect.gen(function* () {
    const inFrame = yield* pw("finding the reference picture", () =>
      frame.evaluate(() => {
        let best: { x: number; y: number; width: number; height: number } | null = null
        for (const el of Array.from(document.querySelectorAll(".challenge-header *"))) {
          const r = el.getBoundingClientRect()
          const picture = el.tagName === "IMG" || el.tagName === "CANVAS" || getComputedStyle(el).backgroundImage.startsWith("url(")
          if (picture && r.width >= 40 && r.height >= 40 && (!best || r.width * r.height > best.width * best.height)) {
            best = { x: r.x, y: r.y, width: r.width, height: r.height }
          }
        }
        return best
      }))
    if (!inFrame) return undefined
    const element = yield* pw("finding the challenge frame", () => frame.frameElement())
    const offset = yield* pw("measuring the challenge frame", () => element.boundingBox())
    if (!offset) return undefined
    return { x: offset.x + inFrame.x, y: offset.y + inFrame.y, width: inFrame.width, height: inFrame.height }
  })

/**
 * Reads the round on screen into a [`Challenge`], with the page area its image shows.
 *
 * The image is cut off below hCaptcha's instruction banner, which goes in as text only. A grid
 * round's banner can hold a reference object the instruction compares the tiles to: that picture
 * goes along on its own. Only visible tiles count, since hCaptcha keeps an earlier grid round's
 * tiles hidden in the frame.
 */
const read = (page: Page, frame: Frame) =>
  Effect.gen(function* () {
    const instruction = (yield* pw("reading the instruction", () =>
      frame.locator(".challenge-prompt, .prompt-text").first().innerText({ timeout: 5000 }),
    )).trim().split("\n")[0] ?? ""
    const tiles = frame.locator(".task-image:visible")
    const tileCount = yield* pw("counting tiles", () => tiles.count())
    let area: Area
    let reference: Uint8Array | undefined
    if (tileCount >= 2) {
      area = yield* boxOf("the tile grid", frame.locator(".task-grid:visible").first())
      const refArea = yield* referenceArea(page, frame).pipe(Effect.orElseSucceed(() => undefined))
      // A small picture: a drawn one is well above 1.5 KB, a blank one below.
      if (refArea) reference = yield* drawnImage(page, refArea, 1_500)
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
      reference,
    }
    return { challenge, area, tiles }
  })

/**
 * Carries out `answer` with the mouse, with image pixels mapped onto `area`. `done.clicks` counts
 * the clicks and drags made, so a failure tells whether the round was touched.
 */
const apply = (page: Page, answer: Answer, challenge: Challenge, area: Area, tiles: Locator, done: { clicks: number }) =>
  Effect.gen(function* () {
    if (answer.kind === "grid") {
      // At the tile's center with the mouse, as a person would, not waiting for the element to settle.
      for (const index of answer.tiles) {
        const box = yield* boxOf(`tile ${index}`, tiles.nth(index))
        yield* pw(`clicking tile ${index}`, () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2))
        done.clicks += 1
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
        done.clicks += 1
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
        done.clicks += 1
        yield* pause(400)
      }
    }
  })

/** Presses the round's submit button (Next / Verify). */
const submit = (frame: Frame) =>
  pw("submitting", () => frame.locator(".button-submit").first().click({ timeout: 5000 }))

/** While it checks an answer, hCaptcha dims the picture (2 % change). A new round changes 38 % or more. */
const NEW_ROUND = 0.1

/** hCaptcha is done with the challenge: it gave a token or an error, or closed it. */
const finished = (page: Page) =>
  Effect.gen(function* () {
    const now = yield* state(page)
    return Boolean(now.token || now.error) || !(yield* shownChallenge(page))
  })

/**
 * Waits (up to 20 s) after a submit until the round is over: the challenge finished, or a new
 * picture in `area`. Reading earlier takes the old round, still being checked, for a new one.
 */
const roundOver = (page: Page, area: Area, answered: Uint8Array) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 40; attempt++) {
      yield* pause(500)
      if (yield* finished(page)) return
      const shot = yield* pw("screenshot", () => page.screenshot({ type: "png", clip: area })).pipe(Effect.option)
      if (shot._tag === "Some" && pictureChange(new Uint8Array(shot.value), answered) > NEW_ROUND) return
    }
  })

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
    const openWidget = widgetOpener(lang)

    const solve = Effect.fn("HCaptcha.solve")(function* (request: SolveRequest) {
      const page = yield* browser.page(request.proxy).pipe(
        Effect.mapError((e) => new SolveError({ code: "ERROR_PROXY_CONNECT_REFUSED", message: e.message, cause: e })),
      )
      yield* openWidget(page, request, (name, data) => runs.save(request.taskId, name, data))
      const pageShot = yield* pw("screenshot", () => page.screenshot({ type: "png" })).pipe(Effect.option)
      if (pageShot._tag === "Some") yield* runs.save(request.taskId, "0-page.png", new Uint8Array(pageShot.value))

      if (!request.invisible) {
        yield* pause(800 + Math.random() * 700)
        yield* pw("clicking the checkbox", () => checkboxOf(page).click())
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
          yield* Effect.logInfo("round not readable, looking again").pipe(Effect.annotateLogs({ round, why: reading.failure.message }))
          continue
        }
        const { challenge, area, tiles } = reading.success
        yield* Effect.logInfo("round").pipe(Effect.annotateLogs({ round, instruction: challenge.instruction, layout: challenge.layout._tag }))
        yield* runs.save(request.taskId, `${round}-challenge.png`, challenge.image)
        if (challenge.reference) yield* runs.save(request.taskId, `${round}-reference.png`, challenge.reference)
        const answer = yield* vision.answer(challenge).pipe(
          Effect.mapError((e) => new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: e.message, cause: e })),
        )
        yield* runs.save(request.taskId, `${round}-answer.json`, JSON.stringify({ instruction: challenge.instruction, answer }, null, 2))
        // An answer that doesn't fit the round is asked for again, before anything is clicked.
        const problem = problemWith(answer, challenge)
        if (problem) {
          yield* Effect.logInfo("unusable answer, asking again").pipe(Effect.annotateLogs({ round, why: problem }))
          continue
        }
        // hCaptcha can finish while the model looks at the picture: the token is picked up next turn.
        if (yield* finished(page)) continue
        // A step that fails before the first click (an overlay over the tiles, a page switching) gets
        // the round read again. After a click it can't: a second click on a tile unselects it.
        const done = { clicks: 0 }
        const applied = yield* apply(page, answer, challenge, area, tiles, done).pipe(Effect.result)
        if (applied._tag === "Failure") {
          if (done.clicks > 0 && !(yield* finished(page))) return yield* applied.failure
          yield* Effect.logInfo("answer not carried out, looking again").pipe(Effect.annotateLogs({ round, why: applied.failure.message }))
          continue
        }
        yield* pause(500)
        const shot = yield* pw("screenshot", () => page.screenshot({ type: "png", clip: area })).pipe(Effect.option)
        if (shot._tag === "Some") yield* runs.save(request.taskId, `${round}-clicked.png`, new Uint8Array(shot.value))
        const submitted = yield* submit(frame).pipe(Effect.result)
        if (submitted._tag === "Failure") {
          if (yield* finished(page)) continue
          return yield* submitted.failure
        }
        yield* roundOver(page, area, shot._tag === "Some" ? new Uint8Array(shot.value) : challenge.image)
      }

      const { token } = yield* state(page)
      const userAgent = yield* pw("reading the user agent", () => page.evaluate(() => navigator.userAgent))
      yield* Effect.logInfo("solved").pipe(Effect.annotateLogs({ rounds: round }))
      return { token: token!, userAgent }
    }, Effect.scoped)

    return { solve }
  }))
}
