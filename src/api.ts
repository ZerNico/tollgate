import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { Schema } from "effect"

/**
 * The YesCaptcha / anti-captcha style API: create a task, poll its result. Errors come back as
 * `errorId: 1` with HTTP 200, as those clients expect.
 */

const Task = Schema.Struct({
  type: Schema.String,
  websiteURL: Schema.optional(Schema.String),
  websiteKey: Schema.optional(Schema.String),
  isInvisible: Schema.optional(Schema.Boolean),
  enterprisePayload: Schema.optional(Schema.Struct({ rqdata: Schema.optional(Schema.String) })),
  // `HCaptchaTask` (with proxy): solved through the caller's proxy.
  proxyType: Schema.optional(Schema.String),
  proxyAddress: Schema.optional(Schema.String),
  proxyPort: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
  proxyLogin: Schema.optional(Schema.String),
  proxyPassword: Schema.optional(Schema.String),
})
export type Task = typeof Task.Type

const Error = {
  errorCode: Schema.optional(Schema.String),
  errorDescription: Schema.optional(Schema.String),
}

export const CreateTaskResponse = Schema.Struct({
  errorId: Schema.Number,
  taskId: Schema.optional(Schema.String),
  ...Error,
})

export const TaskResultResponse = Schema.Struct({
  errorId: Schema.Number,
  status: Schema.optional(Schema.Literals(["processing", "ready"])),
  solution: Schema.optional(Schema.Struct({
    gRecaptchaResponse: Schema.String,
    token: Schema.String,
    userAgent: Schema.String,
  })),
  ...Error,
})

export const BalanceResponse = Schema.Struct({
  errorId: Schema.Number,
  balance: Schema.optional(Schema.Number),
  ...Error,
})

export const Api = HttpApi.make("tollgate").add(
  HttpApiGroup.make("tasks", { topLevel: true })
    .add(HttpApiEndpoint.post("createTask", "/createTask", {
      payload: Schema.Struct({ clientKey: Schema.String, task: Task }),
      success: CreateTaskResponse,
    }))
    .add(HttpApiEndpoint.post("getTaskResult", "/getTaskResult", {
      payload: Schema.Struct({ clientKey: Schema.String, taskId: Schema.String }),
      success: TaskResultResponse,
    }))
    .add(HttpApiEndpoint.post("getBalance", "/getBalance", {
      payload: Schema.Struct({ clientKey: Schema.String }),
      success: BalanceResponse,
    }))
    .add(HttpApiEndpoint.get("health", "/health", {
      success: Schema.Struct({ status: Schema.Literal("ok") }),
    })),
)
