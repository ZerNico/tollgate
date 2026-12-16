import { createServer } from "node:http"
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { HttpRouter } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Effect, Layer, Logger, Option, Redacted, References } from "effect"
import { Api } from "./api.ts"
import { Browser } from "./browser.ts"
import { proxyOf } from "./proxy.ts"
import { HCaptcha } from "./providers/hcaptcha.ts"
import { Runs } from "./runs.ts"
import { Settings } from "./settings.ts"
import { Tasks } from "./tasks.ts"
import { Vision } from "./vision.ts"

// Node runs with --no-warnings, so warnings are printed here: all but Camoucat's advice to look up
// a proxy's exit IP, which is off on purpose (see Browser).
process.on("warning", (warning) => {
  if (warning.name === "LeakWarning" && warning.message.includes("geoip")) return
  console.warn(`(node:${process.pid}) ${warning.name}: ${warning.message}`)
})

const HCAPTCHA_TYPES = new Set(["HCaptchaTaskProxyless", "HCaptchaTask"])

const fail = (errorCode: string, errorDescription: string) => ({ errorId: 1, errorCode, errorDescription })

const TasksApi = HttpApiBuilder.group(Api, "tasks", (handlers) =>
  Effect.gen(function* () {
    const settings = yield* Settings
    const tasks = yield* Tasks
    const authorized = (key: string) => key === Redacted.value(settings.clientKey)

    return handlers
      .handle("createTask", ({ payload: { clientKey, task } }) =>
        Effect.gen(function* () {
          if (!authorized(clientKey)) return fail("ERROR_KEY_DOES_NOT_EXIST", "unknown clientKey")
          if (!HCAPTCHA_TYPES.has(task.type)) return fail("ERROR_TASK_NOT_SUPPORTED", `task type ${task.type} is not supported`)
          if (!task.websiteURL || !task.websiteKey) return fail("ERROR_BAD_PARAMETERS", "websiteURL and websiteKey are required")
          if (task.type === "HCaptchaTask" && proxyOf(task) === undefined) {
            return fail("ERROR_BAD_PARAMETERS", "HCaptchaTask needs proxyAddress and proxyPort")
          }
          const taskId = yield* tasks.create("hcaptcha", {
            websiteURL: task.websiteURL,
            websiteKey: task.websiteKey,
            invisible: task.isInvisible ?? false,
            rqdata: task.enterprisePayload?.rqdata,
            proxy: proxyOf(task),
          })
          return { errorId: 0, taskId }
        }))
      .handle("getTaskResult", ({ payload: { clientKey, taskId } }) =>
        Effect.sync(() => {
          if (!authorized(clientKey)) return fail("ERROR_KEY_DOES_NOT_EXIST", "unknown clientKey")
          const task = tasks.get(taskId)
          if (Option.isNone(task)) return fail("ERROR_NO_SUCH_CAPCHA_ID", "unknown or expired taskId")
          switch (task.value._tag) {
            case "Processing":
              return { errorId: 0, status: "processing" as const }
            case "Ready": {
              const { token, userAgent } = task.value.solution
              return { errorId: 0, status: "ready" as const, solution: { gRecaptchaResponse: token, token, userAgent } }
            }
            case "Failed":
              return fail(task.value.error.code, task.value.error.message)
          }
        }))
      .handle("getBalance", ({ payload: { clientKey } }) =>
        Effect.succeed(authorized(clientKey) ? { errorId: 0, balance: 0 } : fail("ERROR_KEY_DOES_NOT_EXIST", "unknown clientKey")))
      .handle("health", () => Effect.succeed({ status: "ok" as const }))
  }))

const Server = Layer.unwrap(Effect.gen(function* () {
  const settings = yield* Settings
  // Every request (Orbiter polls each task every few seconds) only at debug.
  return HttpRouter.serve(HttpApiBuilder.layer(Api).pipe(Layer.provide(TasksApi)), {
    disableLogger: settings.logLevel !== "debug",
  }).pipe(
    Layer.provide(NodeHttpServer.layer(() => createServer(), { port: settings.port, host: settings.host })),
  )
}))

const LEVELS = { debug: "Debug", info: "Info", warn: "Warn", error: "Error" } as const
const LOGGERS = { logfmt: Logger.consoleLogFmt, json: Logger.consoleJson, pretty: Logger.consolePretty() } as const

/** The log format and level from the settings, for everything below. */
const Logging = Layer.unwrap(Effect.gen(function* () {
  const settings = yield* Settings
  return Layer.mergeAll(
    Logger.layer([LOGGERS[settings.logFormat]]),
    Layer.succeed(References.MinimumLogLevel, LEVELS[settings.logLevel]),
  )
}))

const Main = Server.pipe(
  Layer.provide(Tasks.layer),
  Layer.provide(HCaptcha.layer),
  Layer.provide(Layer.mergeAll(Browser.layer, Vision.layer, Runs.layer)),
  Layer.provide(Logging),
  Layer.provide(Settings.layer),
)

NodeRuntime.runMain(Layer.launch(Main))
