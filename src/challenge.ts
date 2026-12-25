import { Schema } from "effect"
import { PNG } from "pngjs"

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

/**
 * Why `answer` can't be carried out on `challenge` as it is, or `undefined` if it can: the wrong
 * kind for the layout, a tile index outside the grid or twice, or a point outside the image. Checked
 * before the first click, since clicks can't be taken back (a second click on a tile unselects it).
 */
export const problemWith = (answer: Answer, challenge: Challenge): string | undefined => {
  const inside = (p: Point) => p.x >= 0 && p.y >= 0 && p.x <= challenge.width && p.y <= challenge.height
  const { layout } = challenge
  switch (answer.kind) {
    case "grid": {
      if (layout._tag !== "grid") return "tiles answered for a picture"
      const bad = answer.tiles.find((t) => t < 0 || t >= layout.tiles)
      if (bad !== undefined) return `tile ${bad} is outside the ${layout.tiles} tiles`
      if (new Set(answer.tiles).size !== answer.tiles.length) return "a tile is named twice"
      return undefined
    }
    case "points":
      if (layout._tag !== "canvas") return "points answered for a grid"
      if (answer.points.length === 0) return "no points"
      return answer.points.every(inside) ? undefined : "a point is outside the image"
    case "drag":
      if (layout._tag !== "canvas") return "a drag answered for a grid"
      if (answer.moves.length === 0) return "no moves"
      return answer.moves.every((m) => inside(m.from) && inside(m.to)) ? undefined : "a drag point is outside the image"
  }
}

/** The share of pixels (0 to 1) that clearly differ between two PNGs. 1 for different sizes. */
export const pictureChange = (a: Uint8Array, b: Uint8Array): number => {
  const [x, y] = [PNG.sync.read(Buffer.from(a)), PNG.sync.read(Buffer.from(b))]
  if (x.width !== y.width || x.height !== y.height) return 1
  let changed = 0
  for (let i = 0; i < x.data.length; i += 4) {
    if ([0, 1, 2].some((c) => Math.abs(x.data[i + c]! - y.data[i + c]!) > 16)) changed += 1
  }
  return changed / (x.width * x.height)
}
