import { describe, expect, it } from "vitest"

import { PREVIEW_MIN, previewViewBox } from "@/features/canvas/preview"

const card = (x: number, y: number, width = 240, height = 96) => ({
  x,
  y,
  width,
  height,
})

describe("previewViewBox", () => {
  it("shows the minimum area around the origin without items", () => {
    expect(previewViewBox([])).toEqual({
      x: -PREVIEW_MIN.width / 2,
      y: -PREVIEW_MIN.height / 2,
      width: PREVIEW_MIN.width,
      height: PREVIEW_MIN.height,
    })
  })

  it("centres one card in the minimum area, so it does not fill the preview", () => {
    const box = previewViewBox([card(100, 200)])
    expect(box.width).toBe(PREVIEW_MIN.width)
    expect(box.height).toBe(PREVIEW_MIN.height)
    expect(box.x + box.width / 2).toBe(220)
    expect(box.y + box.height / 2).toBe(248)
  })

  it("fits a wide spread with a margin around its bounding box", () => {
    const box = previewViewBox([card(0, 0), card(4760, 1904)])
    // Bounding box 5000 x 2000, a tenth of the larger side on each side.
    expect(box).toEqual({ x: -500, y: -500, width: 6000, height: 3000 })
  })
})
