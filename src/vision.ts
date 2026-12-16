import { FetchHttpClient } from "effect/http"
import { LanguageModel } from "effect/ai"
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat"
import { Context, Data, Effect, Layer, Schema } from "effect"
import { Answer, type Challenge } from "./challenge.ts"
import { Settings } from "./settings.ts"

export class VisionError extends Data.TaggedError("VisionError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

/** The built-in system prompt. `VISION_SYSTEM_PROMPT` replaces it. */
export const SYSTEM = `You solve image challenges from CAPTCHA widgets (hCaptcha and similar) for an automated login.
You get the challenge's instruction (in any language) and its image. Look carefully, then answer with JSON only, no other text.

Answer formats:
- Click points: {"kind":"points","points":[{"x":..,"y":..}, ...]}. Use it when the instruction asks to click or select objects, shapes or places in one picture. Give one point per object to click, at the object's center. Click exactly as many as the instruction asks for.
- Drag: {"kind":"drag","moves":[{"from":{"x":..,"y":..},"to":{"x":..,"y":..}}]}. Use it when a piece has to be moved or dragged somewhere.
- Tiles: {"kind":"grid","tiles":[0,3,...]}. Only for grid layouts: indices of the matching tiles, counted from 0, left to right, top to bottom. When the instruction compares the tiles to a reference object, its picture comes as a separate image first. It is not a tile.

Coordinates are pixels of the image you get, with (0,0) at its top left corner.`

const describe = (challenge: Challenge): string =>
  challenge.layout._tag === "grid"
    ? `Layout: a grid of ${challenge.layout.tiles} tiles (answer with "grid").`
    : `Layout: one picture of ${challenge.width}x${challenge.height} pixels (answer with "points" or "drag").`

/** The first JSON object in `text`, allowing code fences around it. */
const jsonOf = (text: string): string | undefined => {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  return start >= 0 && end > start ? text.slice(start, end + 1) : undefined
}

const decodeAnswer = Schema.decodeUnknownEffect(Schema.fromJsonString(Answer))

/** Reads a challenge and says what to do on it. */
export class Vision extends Context.Service<Vision, {
  readonly answer: (challenge: Challenge) => Effect.Effect<Answer, VisionError>
}>()("tollgate/Vision") {
  static readonly layerNoDeps = Layer.effect(Vision, Effect.gen(function* () {
    const model = yield* LanguageModel.LanguageModel
    const system = (yield* Settings).visionSystemPrompt ?? SYSTEM
    const answer = Effect.fn("Vision.answer")(function* (challenge: Challenge) {
      const response = yield* model.generateText({
        prompt: [
          { role: "system", content: system },
          {
            role: "user",
            content: [
              { type: "text", text: `Instruction: ${challenge.instruction}\n${describe(challenge)}` },
              ...(challenge.reference
                ? [
                    { type: "text" as const, text: "Reference object:" },
                    { type: "file" as const, mediaType: "image/png", data: challenge.reference },
                    { type: "text" as const, text: "The challenge:" },
                  ]
                : []),
              { type: "file", mediaType: "image/png", data: challenge.image },
            ],
          },
        ],
      }).pipe(Effect.mapError((cause) => new VisionError({ message: "the model call failed", cause })))
      const json = jsonOf(response.text)
      if (json === undefined) {
        return yield* new VisionError({ message: `no JSON in the answer: ${response.text.slice(0, 200)}` })
      }
      const parsed = yield* decodeAnswer(json).pipe(
        Effect.mapError((cause) => new VisionError({ message: `unusable answer: ${json.slice(0, 200)}`, cause })),
      )
      yield* Effect.logDebug("vision answer").pipe(Effect.annotateLogs({ kind: parsed.kind, raw: json.slice(0, 300) }))
      return parsed
    })
    return { answer }
  }))

  /** With the OpenAI-compatible model from the settings. */
  static readonly layer = Layer.unwrap(Effect.gen(function* () {
    const settings = yield* Settings
    return Vision.layerNoDeps.pipe(
      Layer.provide(OpenAiLanguageModel.layer({ model: settings.modelName })),
      Layer.provide(OpenAiClient.layer({ apiUrl: settings.modelUrl, apiKey: settings.modelKey })),
      Layer.provide(FetchHttpClient.layer),
    )
  }))
}
