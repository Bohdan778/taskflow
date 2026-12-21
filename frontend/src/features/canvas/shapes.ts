/**
 * Shapes on the canvas (#223, spec 6.6) as pure functions and constants:
 * the kinds, the fill and border palettes by name, the defaults, a shape's
 * data from the server and where its text may go.
 *
 * Colors are names, as for notes: canvas-editor.css gives each its light
 * and dark shade, so the dark theme never shows the light one's (spec 6.6).
 */
import { NOTE_COLORS } from "@/features/canvas/notes"
import type { components } from "@/lib/api"

export type ShapeData = components["schemas"]["ShapeData"]
export type ShapeKind = NonNullable<ShapeData["shape"]>
export type ShapeFill = NonNullable<ShapeData["fill"]>
export type ShapeBorder = NonNullable<ShapeData["border"]>

/** A shape's smallest side, as the API checks it: smaller can't be picked up. */
export const SHAPE_MIN_SIZE = 24
/** …and its largest, the API's coordinate limit. */
export const SHAPE_MAX_SIZE = 1_000_000
/** A shape put by a click or by Enter. */
export const SHAPE_WIDTH = 160
export const SHAPE_HEIGHT = 100

export const SHAPE_KINDS: readonly { value: ShapeKind; name: string }[] = [
  { value: "rectangle", name: "Rectangle" },
  { value: "rounded", name: "Rounded rectangle" },
  { value: "ellipse", name: "Ellipse" },
  { value: "diamond", name: "Diamond" },
]

/** The fill: none, then the notes' palette. */
export const SHAPE_FILLS: readonly { value: ShapeFill; name: string }[] = [
  { value: "none", name: "No fill" },
  ...NOTE_COLORS,
]

/** The border: none, the text's own color, then the notes' palette. */
export const SHAPE_BORDERS: readonly { value: ShapeBorder; name: string }[] = [
  { value: "none", name: "No border" },
  { value: "default", name: "Default" },
  ...NOTE_COLORS,
]

export const DEFAULT_SHAPE: Required<ShapeData> = {
  shape: "rectangle",
  fill: "blue",
  border: "default",
  text: "",
}

const oneOf = <T extends string>(
  list: readonly { value: T }[],
  value: unknown,
  fallback: T
): T => (list.some((c) => c.value === value) ? (value as T) : fallback)

/** A shape's data from the server, with anything missing or unknown at its default. */
export function shapeData(data: unknown): Required<ShapeData> {
  const d = (data ?? {}) as Partial<ShapeData>
  return {
    shape: oneOf(SHAPE_KINDS, d.shape, DEFAULT_SHAPE.shape),
    fill: oneOf(SHAPE_FILLS, d.fill, DEFAULT_SHAPE.fill),
    border: oneOf(SHAPE_BORDERS, d.border, DEFAULT_SHAPE.border),
    text: typeof d.text === "string" ? d.text : "",
  }
}

/** "Rectangle", "Ellipse"…: the kind as a title (a label, a menu). */
export function shapeTitle(kind: ShapeKind): string {
  return SHAPE_KINDS.find((k) => k.value === kind)!.name
}

/** "rectangle", "ellipse"…: the kind in a sentence ("Added an ellipse."). */
export function shapeName(kind: ShapeKind): string {
  return shapeTitle(kind).toLowerCase()
}

/** "a rectangle", "an ellipse". */
export function aShape(kind: ShapeKind): string {
  const name = shapeName(kind)
  return `${/^[aeiou]/.test(name) ? "an" : "a"} ${name}`
}

/**
 * How far in from each side the text of a shape starts, as a share of its
 * width and height: the largest box an ellipse or a diamond holds whole
 * (an ellipse's inner rectangle at 45°, a diamond's at half its sides).
 */
export function textInset(kind: ShapeKind): { x: number; y: number } {
  switch (kind) {
    case "ellipse":
      // (1 - 1/√2) / 2 of each side, rounded up.
      return { x: 0.15, y: 0.15 }
    case "diamond":
      return { x: 0.25, y: 0.25 }
    default:
      return { x: 0, y: 0 }
  }
}

/**
 * The frame a drag of the Shape tool draws, in canvas coordinates: from
 * one corner to the other; with Shift, a square (a circle for an
 * ellipse) as big as the longer side, toward where the pointer went.
 */
export function drawnFrame(
  a: { x: number; y: number },
  b: { x: number; y: number },
  square = false
): { x: number; y: number; width: number; height: number } {
  let width = Math.abs(b.x - a.x)
  let height = Math.abs(b.y - a.y)
  if (square) width = height = Math.max(width, height)
  return {
    x: b.x < a.x ? a.x - width : a.x,
    y: b.y < a.y ? a.y - height : a.y,
    width,
    height,
  }
}
