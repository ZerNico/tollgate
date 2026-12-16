import { Schema } from "effect"

/**
 * A challenge as the vision step sees it, whatever widget it came from: the instruction, one
 * image, and how it is laid out. Coordinates in answers are pixels of `image`.
 */
export interface Challenge {
  readonly instruction: string
  /** PNG. */
  readonly image: Uint8Array
  readonly width: number
  readonly height: number
  /**
   * `canvas`: one picture, answered with points or drags. `grid`: `tiles` pictures in a grid
   * (left to right, top to bottom), answered with tile indices.
   */
  readonly layout: { readonly _tag: "canvas" } | { readonly _tag: "grid"; readonly tiles: number }
  /** A reference picture the instruction compares to ("bigger than the reference object"), PNG. */
  readonly reference?: Uint8Array | undefined
}

export const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number })
export type Point = typeof Point.Type

/** What to do on the challenge: click points, drag from one point to another, or pick tiles. */
export const Answer = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("points"), points: Schema.Array(Point) }),
  Schema.Struct({
    kind: Schema.Literal("drag"),
    moves: Schema.Array(Schema.Struct({ from: Point, to: Point })),
  }),
  Schema.Struct({ kind: Schema.Literal("grid"), tiles: Schema.Array(Schema.Int) }),
])
export type Answer = typeof Answer.Type

/** Width and height of a PNG, from its IHDR chunk. */
export const pngSize = (png: Uint8Array): { width: number; height: number } => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}
