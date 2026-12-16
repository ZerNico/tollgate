import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Answer, pngSize } from "../src/challenge.ts"

/** A minimal PNG header (signature + IHDR) for the given size. */
const png = (width: number, height: number) => {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

describe("pngSize", () => {
  it("reads width and height from the IHDR chunk", () => {
    expect(pngSize(png(500, 360))).toEqual({ width: 500, height: 360 })
  })
})

describe("Answer", () => {
  const decode = Schema.decodeUnknownEffect(Answer)

  it.effect("accepts points, drags and tiles", () =>
    Effect.gen(function* () {
      const points = yield* decode({ kind: "points", points: [{ x: 1, y: 2 }] })
      expect(points.kind).toBe("points")
      const drag = yield* decode({ kind: "drag", moves: [{ from: { x: 0, y: 0 }, to: { x: 5, y: 5 } }] })
      expect(drag.kind).toBe("drag")
      const grid = yield* decode({ kind: "grid", tiles: [0, 4, 8] })
      expect(grid.kind).toBe("grid")
    }))

  it.effect("rejects an unknown kind", () =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(decode({ kind: "wave", points: [] }))
      expect(result._tag).toBe("Failure")
    }))
})
