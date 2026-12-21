/** Alignment guides while dragging (#225, spec 6.2). */
import { describe, expect, it } from "vitest"

import { frameOf, snapTo } from "@/features/canvas/snap"

const box = (x: number, y: number, width = 100, height = 50) => ({
  x,
  y,
  width,
  height,
})

describe("snapTo", () => {
  it("lines a left edge up with a near one, and shows a guide", () => {
    const snap = snapTo(box(204, 300), [box(200, 0)], 6)
    expect(snap).toMatchObject({ dx: -4, dy: 0 })
    expect(snap.guides).toContainEqual({ axis: "x", at: 200, from: 0, to: 350 })
  })

  it("lines middles up, on both axes", () => {
    // Middle x 255 → 250; middle y 128 → 125.
    const snap = snapTo(box(205, 103), [box(200, 100), box(500, 100)], 6)
    expect(snap.dx).toBe(-5)
    expect(snap.dy).toBe(-3)
  })

  it("takes the nearest of several", () => {
    expect(snapTo(box(103, 0), [box(100, 500), box(105, 900)], 6).dx).toBe(2)
  })

  it("does not snap farther than the threshold", () => {
    const snap = snapTo(box(220, 300), [box(200, 0)], 6)
    expect(snap).toEqual({ dx: 0, dy: 0, guides: [] })
  })

  it("lines a right edge up with a left one", () => {
    expect(snapTo(box(0, 0), [box(103, 400)], 6).dx).toBe(3)
  })
})

describe("frameOf", () => {
  it("is the frame around the rectangles", () => {
    expect(frameOf([box(10, 20), box(200, 5, 50, 10)])).toEqual({
      x: 10,
      y: 5,
      width: 240,
      height: 65,
    })
  })
})
