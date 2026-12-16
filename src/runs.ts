import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Context, Effect, Layer } from "effect"
import { Settings } from "./settings.ts"

/** Saves what each solve saw and did under `runs/<taskId>/`, to see why one failed. */
export class Runs extends Context.Service<Runs, {
  readonly save: (taskId: string, name: string, data: Uint8Array | string) => Effect.Effect<void>
}>()("tollgate/Runs") {
  static readonly layer = Layer.effect(Runs, Effect.gen(function* () {
    const settings = yield* Settings
    const save = (taskId: string, name: string, data: Uint8Array | string) =>
      Effect.promise(async () => {
        const dir = join(settings.runsDir, taskId)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, name), data)
      }).pipe(Effect.catchCause(() => Effect.logWarning("could not save run file").pipe(Effect.annotateLogs({ taskId, name }))))
    return { save }
  }))
}
