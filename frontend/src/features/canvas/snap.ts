/**
 * Alignment guides while dragging (#225, spec 6.2): the dragged items snap
 * to the edges and middles of the items around them, and a guide line
 * shows what they line up with. Alt turns it off (the editor decides).
 */
import type { Rect } from "@/features/canvas/sections"

/** A guide line in canvas coordinates: x = at (vertical) or y = at. */
export type Guide = {
  axis: "x" | "y"
  at: number
  from: number
  to: number
}

/** How near, in screen pixels, an edge or a middle snaps. */
export const SNAP_DISTANCE = 6

const xs = (r: Rect) => [r.x, r.x + r.width / 2, r.x + r.width]
const ys = (r: Rect) => [r.y, r.y + r.height / 2, r.y + r.height]

/** The smallest move along one axis that lines a value up with another. */
function nearest(
  mine: readonly number[],
  theirs: readonly Rect[],
  of: (r: Rect) => number[],
  threshold: number
): number | null {
  let best: number | null = null
  for (const other of theirs) {
    for (const o of of(other)) {
      for (const m of mine) {
        const d = o - m
        if (
          Math.abs(d) <= threshold &&
          (best === null || Math.abs(d) < Math.abs(best))
        ) {
          best = d
        }
      }
    }
  }
  return best
}

/**
 * How far to move the dragged items' frame (`moving`) so an edge or its
 * middle lines up with one of `others`, at most `threshold` canvas pixels
 * on each axis, and the guides to show for it.
 */
export function snapTo(
  moving: Rect,
  others: readonly Rect[],
  threshold: number
): { dx: number; dy: number; guides: Guide[] } {
  const dx = nearest(xs(moving), others, xs, threshold) ?? 0
  const dy = nearest(ys(moving), others, ys, threshold) ?? 0
  const at = {
    x: moving.x + dx,
    y: moving.y + dy,
    width: moving.width,
    height: moving.height,
  }
  const guides: Guide[] = []
  const lined = (a: number, b: number) => Math.abs(a - b) < 0.5
  for (const line of new Set(xs(at))) {
    const along = others.filter((o) => xs(o).some((v) => lined(v, line)))
    if (along.length === 0) continue
    guides.push({
      axis: "x",
      at: line,
      from: Math.min(at.y, ...along.map((o) => o.y)),
      to: Math.max(at.y + at.height, ...along.map((o) => o.y + o.height)),
    })
  }
  for (const line of new Set(ys(at))) {
    const along = others.filter((o) => ys(o).some((v) => lined(v, line)))
    if (along.length === 0) continue
    guides.push({
      axis: "y",
      at: line,
      from: Math.min(at.x, ...along.map((o) => o.x)),
      to: Math.max(at.x + at.width, ...along.map((o) => o.x + o.width)),
    })
  }
  return { dx, dy, guides }
}

/** The frame around rectangles. */
export function frameOf(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  }
}
