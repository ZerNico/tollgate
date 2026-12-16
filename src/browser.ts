import { Camoucat, NewContext } from "camoucore/camoucat"
import type { Browser as PwBrowser, Page } from "playwright-core"
import { Context, Data, Effect, Layer, type Scope, Semaphore } from "effect"
import { Settings } from "./settings.ts"

export class BrowserError extends Data.TaggedError("BrowserError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

/** A proxy the solve goes through, so the token comes from the caller's IP. */
export interface Proxy {
  readonly server: string
  readonly username?: string | undefined
  readonly password?: string | undefined
}

const keyOf = (proxy?: Proxy) =>
  proxy ? `${proxy.server}\n${proxy.username ?? ""}\n${proxy.password ?? ""}` : "direct"

/**
 * One Camoucat browser per proxy (and one without), launched with that proxy, so everything a
 * browser sends, its own background connections included, leaves through the same proxy as its
 * solves. Each solve gets its own context (and fingerprint) in the browser for its proxy.
 */
export class Browser extends Context.Service<Browser, {
  readonly page: (proxy?: Proxy) => Effect.Effect<Page, BrowserError, Scope.Scope>
}>()("tollgate/Browser") {
  static readonly layer = Layer.effect(Browser, Effect.gen(function* () {
    const settings = yield* Settings
    const browsers = new Map<string, PwBrowser>()
    // One launch at a time, so two solves for a new proxy don't start two browsers.
    const launching = yield* Semaphore.make(1)

    yield* Effect.addFinalizer(() =>
      Effect.promise(() => Promise.allSettled([...browsers.values()].map((b) => b.close()))),
    )

    const browserFor = (proxy?: Proxy) =>
      launching.withPermits(1)(Effect.gen(function* () {
        const key = keyOf(proxy)
        const running = browsers.get(key)
        if (running?.isConnected()) return running
        const browser = yield* Effect.tryPromise({
          try: () =>
            Camoucat({
              headless: settings.headless,
              humanize: true,
              locale: settings.locale,
              os: settings.browserOs,
              ...(proxy ? { proxy } : {}),
              // No exit-IP lookup (Camoucat would download a 54 MB GeoIP database for it): the
              // timezone comes from the host (TZ) and the language from LOCALE, which match a proxy
              // in the same country.
              geoip: false,
              // The notices left (an HTTP proxy carries no UDP, canvas readback noise) are expected.
              i_know_what_im_doing: true,
            }),
          catch: (cause) => new BrowserError({ message: "Camoucat did not start", cause }),
        })
        browsers.set(key, browser)
        yield* Effect.logInfo("Camoucat started").pipe(Effect.annotateLogs({
          version: browser.version(),
          os: settings.browserOs,
          proxy: proxy?.server ?? "none",
          browsers: browsers.size,
        }))
        return browser
      }))

    const page = Effect.fn("Browser.page")(function* (proxy?: Proxy) {
      const browser = yield* browserFor(proxy)
      const context = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => NewContext(browser, { os: settings.browserOs }),
          catch: (cause) => new BrowserError({ message: "no browser context", cause }),
        }),
        (c) => Effect.promise(() => c.close()).pipe(Effect.ignore),
      )
      return yield* Effect.tryPromise({
        try: () => context.newPage(),
        catch: (cause) => new BrowserError({ message: "no page", cause }),
      })
    })
    return { page }
  }))
}
