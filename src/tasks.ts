import { Cause, Context, Duration, Effect, FiberSet, Layer, Option, Schedule, Semaphore } from "effect"
import { HCaptcha } from "./providers/hcaptcha.ts"
import { Settings } from "./settings.ts"
import { SolveError, type SolveRequest, type Solution } from "./solve.ts"

/** How long a finished task's result can be fetched. */
const TTL = Duration.minutes(10)

export type TaskState =
  | { readonly _tag: "Processing"; readonly at: number }
  | { readonly _tag: "Ready"; readonly at: number; readonly solution: Solution }
  | { readonly _tag: "Failed"; readonly at: number; readonly error: SolveError }

/** The task types tollgate takes, and the solver for each. */
export type TaskKind = "hcaptcha"

/** Queued solves: at most `concurrency` at once, each with the solve timeout. */
export class Tasks extends Context.Service<Tasks, {
  readonly create: (kind: TaskKind, request: Omit<SolveRequest, "taskId">) => Effect.Effect<string>
  readonly get: (taskId: string) => Option.Option<TaskState>
}>()("tollgate/Tasks") {
  static readonly layer = Layer.effect(Tasks, Effect.gen(function* () {
    const settings = yield* Settings
    const hcaptcha = yield* HCaptcha
    const slots = yield* Semaphore.make(settings.concurrency)
    const fibers = yield* FiberSet.make()
    const tasks = new Map<string, TaskState>()

    const run = (taskId: string, request: SolveRequest) =>
      hcaptcha.solve(request).pipe(
        Effect.timeoutOrElse({
          duration: settings.solveTimeout,
          orElse: () =>
            Effect.fail(new SolveError({
              code: "ERROR_CAPTCHA_TIMEOUT",
              message: `not solved within ${Duration.format(settings.solveTimeout)}`,
            })),
        }),
        slots.withPermits(1),
        Effect.matchCauseEffect({
          onSuccess: (solution) => Effect.sync(() => tasks.set(taskId, { _tag: "Ready", at: Date.now(), solution })),
          onFailure: (cause) => {
            const error = cause.reasons.find((r) => r._tag === "Fail")?.error
            const failure = error instanceof SolveError
              ? error
              : new SolveError({ code: "ERROR_CAPTCHA_UNSOLVABLE", message: `the solve crashed: ${Cause.pretty(cause).split("\n")[0]}`, cause })
            return Effect.logWarning("task failed").pipe(
              Effect.annotateLogs({
                code: failure.code,
                reason: failure.message,
                ...(error instanceof SolveError ? {} : { cause: Cause.pretty(cause) }),
              }),
              Effect.andThen(Effect.sync(() => tasks.set(taskId, { _tag: "Failed", at: Date.now(), error: failure }))),
            )
          },
        }),
        Effect.annotateLogs({ taskId }),
      )

    const create = Effect.fn("Tasks.create")(function* (_kind: TaskKind, request: Omit<SolveRequest, "taskId">) {
      const taskId = crypto.randomUUID()
      tasks.set(taskId, { _tag: "Processing", at: Date.now() })
      yield* FiberSet.run(fibers, run(taskId, { ...request, taskId }))
      yield* Effect.logInfo("task created").pipe(
        Effect.annotateLogs({ taskId, websiteURL: request.websiteURL, proxied: request.proxy !== undefined }),
      )
      return taskId
    })

    // Drop finished results after the TTL.
    yield* Effect.sync(() => {
      const cutoff = Date.now() - Duration.toMillis(TTL)
      for (const [id, task] of tasks) if (task._tag !== "Processing" && task.at < cutoff) tasks.delete(id)
    }).pipe(Effect.repeat(Schedule.spaced(Duration.minutes(1))), Effect.forkScoped)

    return { create, get: (taskId: string) => Option.fromUndefinedOr(tasks.get(taskId)) }
  }))
}
