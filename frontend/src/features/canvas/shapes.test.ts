import { describe, expect, it } from "vitest"

import {
  aShape,
  DEFAULT_SHAPE,
  drawnFrame,
  shapeData,
  shapeName,
  shapeTitle,
  textInset,
} from "@/features/canvas/shapes"

describe("shapeData", () => {
  it("keeps what the server has", () => {
    const data = { shape: "diamond", fill: "none", border: "red", text: "Ok?" }
    expect(shapeData(data)).toEqual(data)
  })

  it("fills in what is missing or unknown", () => {
    expect(shapeData(undefined)).toEqual(DEFAULT_SHAPE)
    expect(
      shapeData({ shape: "star", fill: "default", border: "#000", text: 5 })
    ).toEqual(DEFAULT_SHAPE)
  })
})

describe("names", () => {
  it("names each kind for a sentence", () => {
    expect(shapeTitle("rounded")).toBe("Rounded rectangle")
    expect(shapeName("rounded")).toBe("rounded rectangle")
    expect(aShape("rectangle")).toBe("a rectangle")
    expect(aShape("ellipse")).toBe("an ellipse")
    expect(aShape("diamond")).toBe("a diamond")
  })
})

describe("textInset", () => {
  it("keeps the text inside an ellipse and a diamond", () => {
    expect(textInset("rectangle")).toEqual({ x: 0, y: 0 })
    expect(textInset("rounded")).toEqual({ x: 0, y: 0 })
    // The corner of the inner box lies on the ellipse: (x-.5)²/.25 + … ≤ 1.
    const e = textInset("ellipse")
    expect(((0.5 - e.x) ** 2 + (0.5 - e.y) ** 2) / 0.25).toBeLessThanOrEqual(1)
    // …and on the diamond: |x-.5| + |y-.5| ≤ .5.
    const d = textInset("diamond")
    expect(0.5 - d.x + (0.5 - d.y)).toBeLessThanOrEqual(0.5)
  })
})

describe("drawnFrame", () => {
  it("spans the two corners whichever way the drag went", () => {
    expect(drawnFrame({ x: 100, y: 100 }, { x: 40, y: 160 })).toEqual({
      x: 40,
      y: 100,
      width: 60,
      height: 60,
    })
    expect(drawnFrame({ x: 0, y: 0 }, { x: 200, y: 50 })).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 50,
    })
  })

  it("makes a square of the longer side with Shift, toward the pointer", () => {
    expect(drawnFrame({ x: 100, y: 100 }, { x: 20, y: 130 }, true)).toEqual({
      x: 20,
      y: 100,
      width: 80,
      height: 80,
    })
  })
})
