/** A rectangle in canvas coordinates. */
export type Rect = { x: number; y: number; width: number; height: number }

/**
 * The smallest area a preview shows, in canvas units: a 240-wide task card
 * takes about a fifth of a card's preview, as in the mockup, rather than
 * filling it.
 */
export const PREVIEW_MIN = { width: 1300, height: 590 } as const

/** The margin around the items, as a part of their larger side. */
const MARGIN = 0.1

/**
 * The SVG viewBox of a canvas's preview: the bounding box of its items (the
 * list's `preview`, at most 50 of them) with a margin, grown about its
 * centre to PREVIEW_MIN. Without items, PREVIEW_MIN about the origin.
 */
export function previewViewBox(rects: readonly Rect[]): Rect {
  if (rects.length === 0) {
    return {
      x: -PREVIEW_MIN.width / 2,
      y: -PREVIEW_MIN.height / 2,
      width: PREVIEW_MIN.width,
      height: PREVIEW_MIN.height,
    }
  }
  const left = Math.min(...rects.map((r) => r.x))
  const top = Math.min(...rects.map((r) => r.y))
  const right = Math.max(...rects.map((r) => r.x + r.width))
  const bottom = Math.max(...rects.map((r) => r.y + r.height))
  const margin = Math.max(right - left, bottom - top) * MARGIN
  const width = Math.max(right - left + 2 * margin, PREVIEW_MIN.width)
  const height = Math.max(bottom - top + 2 * margin, PREVIEW_MIN.height)
  return {
    x: (left + right) / 2 - width / 2,
    y: (top + bottom) / 2 - height / 2,
    width,
    height,
  }
}
