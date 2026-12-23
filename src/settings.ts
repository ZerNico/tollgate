import { Config, Context, Duration, Effect, Layer, type Redacted } from "effect"

/** Everything tollgate reads from the environment. */
export interface SettingsShape {
  readonly host: string
  readonly port: number
  /** The key callers send as `clientKey`. */
  readonly clientKey: Redacted.Redacted<string>
  /** OpenAI-compatible endpoint (chat completions) for the vision model. */
  readonly modelUrl: string
  readonly modelName: string
  readonly modelKey: Redacted.Redacted<string>
  /** Replaces the built-in system prompt of the vision step, when set. */
  readonly visionSystemPrompt: string | undefined
  /** Browser locale, so challenge instructions come in a known language. */
  readonly locale: string
  /** The OS the browser fingerprint claims to be. */
  readonly browserOs: "windows" | "macos" | "linux"
  readonly headless: boolean
  /** How long an unused browser stays open. Each holds 100 MB or more. */
  readonly browserIdle: Duration.Duration
  /** Solves at once. */
  readonly concurrency: number
  readonly solveTimeout: Duration.Duration
  /** Where each solve's screenshots go. */
  readonly runsDir: string
  /** Log entries below this level are dropped. `debug` adds HTTP requests and model answers. */
  readonly logLevel: "debug" | "info" | "warn" | "error"
  /** One line per entry: `logfmt` or `json`. `pretty` for reading in a terminal. */
  readonly logFormat: "logfmt" | "json" | "pretty"
}

const config = Config.all({
  host: Config.String("HOST").pipe(Config.withDefault("127.0.0.1")),
  port: Config.Port("PORT").pipe(Config.withDefault(8000)),
  clientKey: Config.Redacted("CLIENT_KEY"),
  modelUrl: Config.String("MODEL_URL"),
  modelName: Config.String("MODEL_NAME"),
  modelKey: Config.Redacted("MODEL_KEY"),
  visionSystemPrompt: Config.String("VISION_SYSTEM_PROMPT").pipe(
    Config.withDefault(""),
    Config.map((prompt) => (prompt.trim() === "" ? undefined : prompt)),
  ),
  locale: Config.String("LOCALE").pipe(Config.withDefault("de-DE")),
  browserOs: Config.Literals(["windows", "macos", "linux"], "BROWSER_OS").pipe(Config.withDefault("windows" as const)),
  headless: Config.Boolean("HEADLESS").pipe(Config.withDefault(true)),
  browserIdle: Config.Duration("BROWSER_IDLE").pipe(Config.withDefault(Duration.minutes(5))),
  concurrency: Config.Int("CONCURRENCY").pipe(Config.withDefault(2)),
  solveTimeout: Config.Duration("SOLVE_TIMEOUT").pipe(Config.withDefault(Duration.seconds(170))),
  runsDir: Config.String("RUNS_DIR").pipe(Config.withDefault("runs")),
  logLevel: Config.Literals(["debug", "info", "warn", "error"], "LOG_LEVEL").pipe(Config.withDefault("info" as const)),
  logFormat: Config.Literals(["logfmt", "json", "pretty"], "LOG_FORMAT").pipe(Config.withDefault("logfmt" as const)),
})

export class Settings extends Context.Service<Settings, SettingsShape>()("tollgate/Settings") {
  static readonly layer = Layer.effect(Settings, Effect.gen(function* () {
    return yield* config
  }))
}
