import { Camoucat, NewContext } from "camoucore/camoucat"
import type { Browser as PwBrowser, Page } from "playwright-core"
import { Context, Data, Effect, Layer, type Scope } from "effect"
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

/** One shared Camoucat browser. Each solve gets its own context (and fingerprint). */
export class Browser extends Context.Service<Browser, {
  readonly page: (proxy?: Proxy) => Effect.Effect<Page, BrowserError, Scope.Scope>
}>()("tollgate/Browser") {
  static readonly layer = Layer.effect(Browser, Effect.gen(function* () {
    const settings = yield* Settings
    const browser: PwBrowser = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => Camoucat({ headless: settings.headless, humanize: true, locale: settings.locale, os: settings.browserOs }),
        catch: (cause) => new BrowserError({ message: "Camoucat did not start", cause }),
      }),
      (b) => Effect.promise(() => b.close()).pipe(Effect.ignore),
    )
    yield* Effect.logInfo("Camoucat started", { version: browser.version(), os: settings.browserOs, headless: settings.headless })

    const page = Effect.fn("Browser.page")(function* (proxy?: Proxy) {
      const context = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => NewContext(browser, { os: settings.browserOs, ...(proxy ? { proxy } : {}) }),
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
