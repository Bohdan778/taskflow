import { describe, expect, it } from "vitest"

import {
  DRAWING_POINTS_MAX,
  drawingData,
  simplify,
  strokeHit,
  strokePath,
  strokeWidth,
  toStroke,
} from "@/features/canvas/drawings"

const line = (n: number, f: (i: number) => { x: number; y: number }) =>
  Array.from({ length: n }, (_, i) => f(i))

describe("drawingData", () => {
  it("keeps what the server sent", () => {
    expect(
      drawingData({
        points: [
          [1, 2],
          [3.5, 4],
        ],
        size: "l",
        color: "red",
      })
    ).toEqual({
      points: [
        [1, 2],
        [3.5, 4],
      ],
      size: "l",
      color: "red",
    })
  })

  it("puts defaults in place of what is missing or unknown", () => {
    expect(
      drawingData({
        points: [[1, 2], [1], "x", [NaN, 1], [5, 6]],
        size: "xl",
        color: "teal",
      })
    ).toEqual({
      points: [
        [1, 2],
        [5, 6],
      ],
      size: "m",
      color: "default",
    })
    expect(drawingData(undefined)).toEqual({
      points: [],
      size: "m",
      color: "default",
    })
  })
})

describe("simplify", () => {
  it("drops the points of a straight run and keeps the ends", () => {
    const straight = line(100, (i) => ({ x: i, y: 2 * i }))
    expect(simplify(straight, 0.5)).toEqual([
      { x: 0, y: 0 },
      { x: 99, y: 198 },
    ])
  })

  it("keeps a corner", () => {
    const corner = [
      ...line(50, (i) => ({ x: i, y: 0 })),
      ...line(50, (i) => ({ x: 50, y: i })),
    ]
    expect(simplify(corner, 0.5)).toEqual([
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 49 },
    ])
  })

  it("keeps the line within epsilon", () => {
    const wave = line(500, (i) => ({ x: i, y: 20 * Math.sin(i / 10) }))
    const kept = simplify(wave, 0.5)
    expect(kept.length).toBeLessThan(100)
    expect(kept.length).toBeGreaterThan(10)
  })
})

describe("toStroke", () => {
  it("frames the points with room for the thickest line and keeps them relative", () => {
    const stroke = toStroke(
      [
        { x: 100.04, y: 200 },
        { x: 150, y: 260.26 },
      ],
      { size: "m", color: "blue", epsilon: 0.5 }
    )
    // Half of the thickest line (8 px) and 1 px more on each side, so a
    // stroke made thicker from the bar still fits its box.
    expect(stroke).toEqual({
      x: 95,
      y: 195,
      width: 60,
      height: 71,
      data: {
        points: [
          [5, 5],
          [55, 65.3],
        ],
        size: "m",
        color: "blue",
      },
    })
  })

  it("keeps every point inside its box", () => {
    const wave = line(300, (i) => ({
      x: -1000.37 + i * 1.13,
      y: 55.55 + 40 * Math.cos(i / 7),
    }))
    for (const size of ["s", "m", "l"] as const) {
      const s = toStroke(wave, { size, color: "default", epsilon: 0.5 })
      // Room for the thickest line, whatever the stroke's own.
      for (const [x, y] of s.data.points) {
        expect(x).toBeGreaterThanOrEqual(strokeWidth("l") / 2)
        expect(y).toBeGreaterThanOrEqual(strokeWidth("l") / 2)
        expect(x).toBeLessThanOrEqual(s.width - strokeWidth("l") / 2)
        expect(y).toBeLessThanOrEqual(s.height - strokeWidth("l") / 2)
        expect(Math.round(x * 10)).toBe(x * 10)
      }
    }
  })

  it("simplifies a stroke until it has at most 2000 points", () => {
    // A zigzag with a corner at every point: simplification within half a
    // pixel keeps them all, so it has to give more.
    const zigzag = line(6000, (i) => ({ x: i, y: i % 2 === 0 ? 0 : 3 }))
    const s = toStroke(zigzag, { size: "s", color: "default", epsilon: 0.5 })
    expect(s.data.points.length).toBeLessThanOrEqual(DRAWING_POINTS_MAX)
    expect(s.data.points[0]).toEqual([5, 5])
    expect(s.data.points.at(-1)![0]).toBe(5999 + 5)
  })

  it("draws a straight line from the first point to the last with Shift", () => {
    const s = toStroke(
      [
        { x: 0, y: 0 },
        { x: 40, y: 80 },
        { x: 100, y: 0 },
      ],
      { size: "s", color: "default", epsilon: 0.5, straight: true }
    )
    expect(s.data.points).toEqual([
      [5, 5],
      [105, 5],
    ])
  })

  it("makes a dot of a press without a move", () => {
    const s = toStroke([{ x: 10, y: 10 }], {
      size: "l",
      color: "default",
      epsilon: 0.5,
    })
    expect(s).toMatchObject({ x: 5, y: 5, width: 10, height: 10 })
    expect(s.data.points).toEqual([
      [5, 5],
      [5, 5],
    ])
  })
})

describe("strokePath", () => {
  it("is a path through the points", () => {
    expect(
      strokePath([
        [1, 2],
        [3.5, 4],
        [5, 6],
      ])
    ).toBe("M1 2 L3.5 4 L5 6")
  })
})

describe("strokeHit", () => {
  // A horizontal line from (100, 100) to (200, 100), 4 px thick.
  const item = {
    x: 97,
    y: 97,
    width: 106,
    height: 6,
    data: drawingData({
      points: [
        [3, 3],
        [103, 3],
      ],
      size: "m",
    }),
  }

  it("touches a stroke pressed on or near its line", () => {
    expect(strokeHit(item, { x: 150, y: 100 }, { x: 150, y: 100 }, 8)).toBe(
      true
    )
    expect(strokeHit(item, { x: 150, y: 110 }, { x: 150, y: 110 }, 8)).toBe(
      true
    )
    expect(strokeHit(item, { x: 150, y: 111 }, { x: 150, y: 111 }, 8)).toBe(
      false
    )
  })

  it("touches a stroke the eraser crossed between two moves", () => {
    expect(strokeHit(item, { x: 150, y: 50 }, { x: 160, y: 150 }, 2)).toBe(true)
    expect(strokeHit(item, { x: 50, y: 50 }, { x: 60, y: 150 }, 2)).toBe(false)
  })

  it("does not touch a stroke by the empty part of its box", () => {
    const diagonal = {
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      data: drawingData({
        points: [
          [0, 0],
          [200, 200],
        ],
        size: "s",
      }),
    }
    expect(strokeHit(diagonal, { x: 180, y: 20 }, { x: 180, y: 20 }, 8)).toBe(
      false
    )
    expect(strokeHit(diagonal, { x: 100, y: 105 }, { x: 100, y: 105 }, 8)).toBe(
      true
    )
  })
})
