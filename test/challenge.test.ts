import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { PNG } from "pngjs"
import { Answer, pictureChange, pngSize, problemWith } from "../src/challenge.ts"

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

describe("problemWith", () => {
  const grid = { instruction: "", image: new Uint8Array(), width: 380, height: 380, layout: { _tag: "grid" as const, tiles: 9 } }
  const canvas = { instruction: "", image: new Uint8Array(), width: 500, height: 360, layout: { _tag: "canvas" as const } }

  it("accepts answers that fit the round", () => {
    expect(problemWith({ kind: "grid", tiles: [0, 4, 8] }, grid)).toBeUndefined()
    expect(problemWith({ kind: "grid", tiles: [] }, grid)).toBeUndefined()
    expect(problemWith({ kind: "points", points: [{ x: 10, y: 350 }] }, canvas)).toBeUndefined()
    expect(problemWith({ kind: "drag", moves: [{ from: { x: 0, y: 0 }, to: { x: 500, y: 360 } }] }, canvas)).toBeUndefined()
  })

  it("rejects tiles outside the grid or named twice", () => {
    expect(problemWith({ kind: "grid", tiles: [0, 3, 9] }, grid)).toBe("tile 9 is outside the 9 tiles")
    expect(problemWith({ kind: "grid", tiles: [-1] }, grid)).toBe("tile -1 is outside the 9 tiles")
    expect(problemWith({ kind: "grid", tiles: [2, 2] }, grid)).toBe("a tile is named twice")
  })

  it("rejects points outside the image, empty answers and the wrong kind", () => {
    expect(problemWith({ kind: "points", points: [{ x: 501, y: 10 }] }, canvas)).toBe("a point is outside the image")
    expect(problemWith({ kind: "points", points: [] }, canvas)).toBe("no points")
    expect(problemWith({ kind: "drag", moves: [] }, canvas)).toBe("no moves")
    expect(problemWith({ kind: "grid", tiles: [1] }, canvas)).toBe("tiles answered for a picture")
    expect(problemWith({ kind: "points", points: [{ x: 1, y: 1 }] }, grid)).toBe("points answered for a grid")
  })
})

describe("pictureChange", () => {
  /** A 10x10 gray picture with its first `marked` pixels white. */
  const picture = (gray: number, marked = 0, size = 10) => {
    const image = new PNG({ width: size, height: size })
    for (let i = 0; i < size * size; i++) image.data.set([...Array(3).fill(i < marked ? 255 : gray), 255], i * 4)
    return new Uint8Array(PNG.sync.write(image))
  }

  it("ignores slight dimming and counts clearly changed pixels", () => {
    expect(pictureChange(picture(100), picture(100))).toBe(0)
    expect(pictureChange(picture(100), picture(110))).toBe(0)
    expect(pictureChange(picture(100), picture(100, 2))).toBeCloseTo(0.02)
    expect(pictureChange(picture(100), picture(200))).toBe(1)
  })

  it("takes pictures of different sizes as changed", () => {
    expect(pictureChange(picture(100), picture(100, 0, 12))).toBe(1)
  })
})
