import { Camoucat, NewContext } from "camoucore/camoucat"
import type { Page } from "playwright-core"
import { Context, Data, Effect, Layer, RcMap, type Scope } from "effect"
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

/** A proxy as a map key (`""` without one), and back. */
const keyOf = (proxy?: Proxy) => (proxy ? JSON.stringify([proxy.server, proxy.username, proxy.password]) : "")
const proxyOfKey = (key: string): Proxy | undefined => {
  if (key === "") return undefined
  const [server, username, password] = JSON.parse(key) as [string, string | null, string | null]
  return { server, username: username ?? undefined, password: password ?? undefined }
}

/**
 * One Camoucat browser per proxy (and one without), launched with that proxy, so everything a
 * browser sends, its own background connections included, leaves through the same proxy as its
 * solves. Each solve gets its own context (and fingerprint) in the browser for its proxy. A
 * browser starts with the first solve that needs it and closes once unused for `browserIdle`.
 */
export class Browser extends Context.Service<Browser, {
  readonly page: (proxy?: Proxy) => Effect.Effect<Page, BrowserError, Scope.Scope>
}>()("tollgate/Browser") {
  static readonly layer = Layer.effect(Browser, Effect.gen(function* () {
    const settings = yield* Settings
    const launch = Effect.fnUntraced(function* (key: string) {
      const proxy = proxyOfKey(key)
      const about = { proxy: proxy?.server ?? "none" }
      const browser = yield* Effect.acquireRelease(
        Effect.tryPromise({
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
        }),
        (b) =>
          Effect.promise(() => b.close()).pipe(
            Effect.ignore,
            Effect.andThen(Effect.logInfo("Camoucat closed").pipe(Effect.annotateLogs(about))),
          ),
      )
      yield* Effect.logInfo("Camoucat started").pipe(
        Effect.annotateLogs({ version: browser.version(), os: settings.browserOs, ...about }),
      )
      return browser
    })
    const browsers = yield* RcMap.make({ lookup: launch, idleTimeToLive: settings.browserIdle })

    /** The browser for `proxy`, in use until the scope closes. A failed or crashed one is replaced. */
    const browserFor = Effect.fnUntraced(function* (proxy?: Proxy) {
      const key = keyOf(proxy)
      const forget = RcMap.invalidate(browsers, key)
      const browser = yield* RcMap.get(browsers, key).pipe(Effect.tapError(() => forget))
      if (browser.isConnected()) return browser
      yield* forget
      return yield* RcMap.get(browsers, key).pipe(Effect.tapError(() => forget))
    })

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
