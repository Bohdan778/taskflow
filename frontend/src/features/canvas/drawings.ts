/**
 * Pencil strokes on the canvas (#224, spec 6.6, 8.2 and 10) as pure
 * functions: the thicknesses and colors, a stroke's data from the server,
 * Ramer–Douglas–Peucker simplification, the item a drawn stroke becomes and
 * whether the eraser touches a stroke.
 *
 * A stroke is a polyline. Its item is the box around its points, with room
 * for the thickest line, and its points are kept relative to the box's
 * corner with one decimal (spec 8.2), so the server can check that they lie
 * in it and a stroke of 2000 points stays well under 64 KB.
 */
import { TEXT_COLORS } from "@/features/canvas/notes"
import type { components } from "@/lib/api"

export type DrawingData = components["schemas"]["DrawingData"]
export type DrawingSize = NonNullable<DrawingData["size"]>
export type DrawingColor = NonNullable<DrawingData["color"]>
export type Point = { x: number; y: number }

/** The most points a stroke keeps after simplification (spec 8.2). */
export const DRAWING_POINTS_MAX = 2000

/** The three thicknesses (spec 6.6), in canvas pixels. */
export const DRAWING_SIZES: readonly {
  value: DrawingSize
  name: string
  width: number
}[] = [
  { value: "s", name: "Thin", width: 2 },
  { value: "m", name: "Medium", width: 4 },
  { value: "l", name: "Thick", width: 8 },
]

/** The colors: the text's own (default), then the notes' palette. */
export const DRAWING_COLORS: readonly { value: DrawingColor; name: string }[] =
  TEXT_COLORS

export const DEFAULT_DRAWING: { size: DrawingSize; color: DrawingColor } = {
  size: "m",
  color: "default",
}

export type Stroke = {
  /** [x, y] from the item's corner, one decimal each. */
  points: [number, number][]
  size: DrawingSize
  color: DrawingColor
}

const oneOf = <T extends string>(
  list: readonly { value: T }[],
  value: unknown,
  fallback: T
): T => (list.some((c) => c.value === value) ? (value as T) : fallback)

const isPair = (p: unknown): p is [number, number] =>
  Array.isArray(p) &&
  p.length === 2 &&
  p.every((v) => typeof v === "number" && Number.isFinite(v))

/** A stroke's data from the server, with anything missing or unknown at its default. */
export function drawingData(data: unknown): Stroke {
  const d = (data ?? {}) as Partial<DrawingData>
  const points = Array.isArray(d.points) ? d.points.filter(isPair) : []
  return {
    points: points.map(([x, y]) => [x, y]),
    size: oneOf(DRAWING_SIZES, d.size, DEFAULT_DRAWING.size),
    color: oneOf(DRAWING_COLORS, d.color, DEFAULT_DRAWING.color),
  }
}

/** The line's width in canvas pixels. */
export function strokeWidth(size: DrawingSize): number {
  return DRAWING_SIZES.find((s) => s.value === size)!.width
}

/** "thin", "medium", "thick": the thickness in a sentence. */
export function sizeName(size: DrawingSize): string {
  return DRAWING_SIZES.find((s) => s.value === size)!.name.toLowerCase()
}

/** The distance from p to the segment a–b. */
function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/**
 * Ramer–Douglas–Peucker: the points that keep the line within `epsilon` of
 * the original, the first and the last always among them. A stack, not
 * recursion, so a long stroke cannot overflow it.
 */
export function simplify(points: readonly Point[], epsilon: number): Point[] {
  if (points.length <= 2) return [...points]
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [from, to] = stack.pop()!
    let farthest = -1
    let distance = epsilon
    for (let i = from + 1; i < to; i++) {
      const d = toSegment(points[i], points[from], points[to])
      if (d > distance) {
        distance = d
        farthest = i
      }
    }
    if (farthest !== -1) {
      keep[farthest] = 1
      stack.push([from, farthest], [farthest, to])
    }
  }
  return points.filter((_, i) => keep[i] === 1)
}

const oneDecimal = (v: number) => Math.round(v * 10) / 10

/**
 * The item a drawn stroke becomes: `points` in canvas coordinates as the
 * pointer went, simplified within `epsilon` (more, if it still has over
 * 2000 points); with `straight` (Shift), only the first and the last. A
 * press without a move is a dot: the same point twice. The box is in whole
 * pixels, with room for half the thickest line's width on each side.
 */
export function toStroke(
  points: readonly Point[],
  options: {
    size: DrawingSize
    color: DrawingColor
    epsilon: number
    straight?: boolean
  }
): { x: number; y: number; width: number; height: number; data: Stroke } {
  if (points.length === 0) throw new Error("A stroke needs a point")
  const drawn = options.straight ? [points[0], points.at(-1)!] : points
  let epsilon = Math.max(options.epsilon, 0)
  let kept = simplify(drawn, epsilon)
  while (kept.length > DRAWING_POINTS_MAX) {
    epsilon = Math.max(epsilon * 2, 0.1)
    kept = simplify(drawn, epsilon)
  }
  if (kept.length === 1) kept = [kept[0], kept[0]]
  // Room for the thickest line, not only this one's: a stroke made
  // thicker from the selection bar still lies within its box.
  const pad = Math.max(...DRAWING_SIZES.map((s) => s.width)) / 2 + 1
  const x = Math.floor(Math.min(...kept.map((p) => p.x)) - pad)
  const y = Math.floor(Math.min(...kept.map((p) => p.y)) - pad)
  const relative = kept.map((p): [number, number] => [
    oneDecimal(p.x - x),
    oneDecimal(p.y - y),
  ])
  return {
    x,
    y,
    width: Math.ceil(Math.max(...relative.map(([px]) => px)) + pad),
    height: Math.ceil(Math.max(...relative.map(([, py]) => py)) + pad),
    data: { points: relative, size: options.size, color: options.color },
  }
}

/** An SVG path through the points (relative to the item's corner). */
export function strokePath(points: readonly [number, number][]): string {
  return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ")
}

/** The distance between the segments a–b and c–d (0 where they cross). */
function betweenSegments(a: Point, b: Point, c: Point, d: Point): number {
  const cross = (o: Point, p: Point, q: Point) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)
  const d1 = cross(c, d, a)
  const d2 = cross(c, d, b)
  const d3 = cross(a, b, c)
  const d4 = cross(a, b, d)
  if (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  ) {
    return 0
  }
  return Math.min(
    toSegment(a, c, d),
    toSegment(b, c, d),
    toSegment(c, a, b),
    toSegment(d, a, b)
  )
}

/**
 * Whether the eraser, moved from `from` to `to` (canvas coordinates; the
 * same point for a press), touches the stroke of an item at `x`, `y`: its
 * path comes within `radius` of the line's edge.
 */
export function strokeHit(
  item: { x: number; y: number; width: number; height: number; data: Stroke },
  from: Point,
  to: Point,
  radius: number
): boolean {
  const reach = radius + strokeWidth(item.data.size) / 2
  if (
    Math.max(from.x, to.x) < item.x - reach ||
    Math.min(from.x, to.x) > item.x + item.width + reach ||
    Math.max(from.y, to.y) < item.y - reach ||
    Math.min(from.y, to.y) > item.y + item.height + reach
  ) {
    return false
  }
  const points = item.data.points.map(([px, py]) => ({
    x: item.x + px,
    y: item.y + py,
  }))
  for (let i = 0; i < points.length - 1; i++) {
    if (betweenSegments(from, to, points[i], points[i + 1]) <= reach) {
      return true
    }
  }
  return false
}
