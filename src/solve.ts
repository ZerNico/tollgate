import { Data } from "effect"
import type { Proxy } from "./browser.ts"

/** What a caller asks to be solved (one task). */
export interface SolveRequest {
  readonly taskId: string
  readonly websiteURL: string
  readonly websiteKey: string
  readonly invisible: boolean
  /** Enterprise data for the widget, if the site sets it. */
  readonly rqdata?: string | undefined
  readonly proxy?: Proxy | undefined
}

export interface Solution {
  readonly token: string
  readonly userAgent: string
}

/** Error codes as YesCaptcha-style callers know them. */
export type SolveErrorCode =
  | "ERROR_CAPTCHA_UNSOLVABLE"
  | "ERROR_PROXY_CONNECT_REFUSED"
  | "ERROR_CAPTCHA_TIMEOUT"

export class SolveError extends Data.TaggedError("SolveError")<{
  readonly code: SolveErrorCode
  readonly message: string
  readonly cause?: unknown
}> {}
