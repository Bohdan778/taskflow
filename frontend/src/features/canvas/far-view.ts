/**
 * The far view of a big canvas (#385): every item as a few SVG paths, in
 * place of thousands of DOM nodes.
 *
 * With the whole canvas of 2000 items (the limit) on screen, a pan moved
 * hundreds of nodes in and out of the page on every frame (React Flow's
 * culling) and the browser painted the rest one by one: 12 to 16 fps at 4x
 * CPU in CI. Far out (under 25 %, zoom-detail.ts) an item is only its box
 * and its colour anyway, so while the view moves the editor draws these
 * paths instead and leaves the nodes out of the rendering (far-layer.tsx).
 *
 * The paths are grouped by their look (one path per fill and border), so
 * the whole canvas is a few dozen SVG elements however many items it has.
 * Positions are in canvas units, from the top left of the items' bounds.
 */
import { strokePath, strokeWidth } from "@/features/canvas/drawings"
import type {
  ShapeBorder,
  ShapeFill,
  ShapeKind,
} from "@/features/canvas/shapes"
import type { Item } from "@/features/canvas/sync"

/** A line between two items, by their client_ids, and its colour's name. */
export type FarLine = { source: string; target: string; color: string }

/** What a far view needs to know besides the items. */
export type FarLooks = {
  /** The size React Flow measured, for items sized by their content. */
  sizeOf(item: Item): { width: number; height: number }
  /** A project's colour, for a card's bar and a project section's frame. */
  projectColor(projectId: number | null): string | null
  /** A card's project and status. */
  card(taskId: number): {
    projectId: number | null
    status: "todo" | "in_progress" | "done" | "archived"
  } | null
  /** Whether a project section's project is archived. */
  archived(projectId: number): boolean
}

/** One path of the far view: its look (CSS classes or colours) and its d. */
export type FarPath = {
  key: string
  /** canvas-editor.css classes, "canvas-far-…". */
  className: string
  /** A user's colour where the class has none (project colours). */
  fill?: string
  stroke?: string
  d: string
  /** A drawing is drawn with its own stroke width. */
  strokeWidth?: number
}

export type FarView = {
  x: number
  y: number
  width: number
  height: number
  /**
   * In drawing order: sections (the outer ones first), lines, cards, their bars,
   * then notes, texts, shapes and drawings. Within a path the items keep
   * their layer's order; across paths the stacking is by kind, a small
   * difference far out, while the view moves.
   */
  paths: FarPath[]
}

/** The radius of a card's and a section's corners (rounded-xl). */
const CARD_RADIUS = 12
/** A note's corners (rounded-md). */
const NOTE_RADIUS = 6
/** The width of a card's project bar (w-1.5). */
const BAR = 6

const n = (v: number) => Math.round(v * 10) / 10

/** A rectangle with rounded corners, as path commands. */
export function roundedRect(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): string {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  if (r === 0) {
    return `M${n(x)} ${n(y)}h${n(width)}v${n(height)}h${n(-width)}z`
  }
  const w = width - 2 * r
  const h = height - 2 * r
  return (
    `M${n(x + r)} ${n(y)}h${n(w)}a${r} ${r} 0 0 1 ${r} ${r}v${n(h)}` +
    `a${r} ${r} 0 0 1 ${-r} ${r}h${n(-w)}a${r} ${r} 0 0 1 ${-r} ${-r}` +
    `v${n(-h)}a${r} ${r} 0 0 1 ${r} ${-r}z`
  )
}

/** A shape's outline in its box, as shape-node.tsx draws it. */
export function shapeOutline(
  kind: ShapeKind,
  x: number,
  y: number,
  width: number,
  height: number
): string {
  // The border lies inside the box, as on the node (2 px wide).
  const h = 1
  if (kind === "ellipse") {
    const rx = Math.max(width / 2 - h, 0)
    const ry = Math.max(height / 2 - h, 0)
    const cy = y + height / 2
    return (
      `M${n(x + h)} ${n(cy)}a${n(rx)} ${n(ry)} 0 1 0 ${n(2 * rx)} 0` +
      `a${n(rx)} ${n(ry)} 0 1 0 ${n(-2 * rx)} 0z`
    )
  }
  if (kind === "diamond") {
    return (
      `M${n(x + width / 2)} ${n(y + h)}L${n(x + width - h)} ${n(y + height / 2)}` +
      `L${n(x + width / 2)} ${n(y + height - h)}L${n(x + h)} ${n(y + height / 2)}z`
    )
  }
  return roundedRect(
    x + h,
    y + h,
    Math.max(width - 2 * h, 0),
    Math.max(height - 2 * h, 0),
    kind === "rounded" ? Math.min(16, width / 4, height / 4) : 2
  )
}

/** Gathers path commands by their look, keeping the looks' first order. */
class Groups {
  private readonly byKey = new Map<string, FarPath & { parts: string[] }>()

  add(look: Omit<FarPath, "d">, d: string) {
    let group = this.byKey.get(look.key)
    if (!group) {
      group = { ...look, d: "", parts: [] }
      this.byKey.set(look.key, group)
    }
    group.parts.push(d)
  }

  paths(): FarPath[] {
    return [...this.byKey.values()].map(({ parts, ...path }) => ({
      ...path,
      d: parts.join(""),
    }))
  }
}

/**
 * The far view of `items`: their bounds and their paths. Hidden items
 * (an item in a collapsed section) are left out by the caller.
 */
export function farView(
  items: readonly Item[],
  looks: FarLooks,
  lines: readonly FarLine[] = []
): FarView {
  if (items.length === 0) return { x: 0, y: 0, width: 0, height: 0, paths: [] }
  const sized = items.map((item) => ({ item, ...looks.sizeOf(item) }))
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const { item, width, height } of sized) {
    left = Math.min(left, item.x)
    top = Math.min(top, item.y)
    right = Math.max(right, item.x + width)
    bottom = Math.max(bottom, item.y + height)
  }
  // Sections below everything, the outer ones first; then the rest by its
  // layer (z), as React Flow orders the nodes.
  const sections = sized
    .filter((s) => s.item.kind === "section")
    .sort(
      (a, b) => Number(a.item.parent !== null) - Number(b.item.parent !== null)
    )
  const rest = sized
    .filter((s) => s.item.kind !== "section")
    .sort((a, b) => a.item.z - b.item.z)

  const below = new Groups()
  const cards = new Groups()
  const bars = new Groups()
  const above = new Groups()
  for (const { item, width, height } of [...sections, ...rest]) {
    const x = item.x - left
    const y = item.y - top
    switch (item.kind) {
      case "section": {
        const closed = item.projectId !== null && looks.archived(item.projectId)
        const color = closed ? null : looks.projectColor(item.projectId)
        const state = item.data.collapsed
          ? "collapsed"
          : closed
            ? "archived"
            : item.projectId !== null
              ? "project"
              : "plain"
        below.add(
          {
            key: `section-${state}-${color ?? ""}`,
            className: `canvas-far-section canvas-far-section-${state}`,
            stroke: color ?? undefined,
          },
          roundedRect(x + 1, y + 1, width - 2, height - 2, CARD_RADIUS)
        )
        break
      }
      case "task": {
        const card = looks.card(item.taskId)
        const status = card?.status ?? "todo"
        const tone =
          status === "archived"
            ? "archived"
            : status === "done"
              ? "done"
              : "open"
        cards.add(
          {
            key: `card-${tone}`,
            className: `canvas-far-card canvas-far-card-${tone}`,
          },
          roundedRect(x + 0.5, y + 0.5, width - 1, height - 1, CARD_RADIUS)
        )
        const color = looks.projectColor(card?.projectId ?? null)
        // The bar runs along the card's left edge, inside its corners.
        bars.add(
          {
            key: `bar-${tone === "done" ? "done" : ""}${color ?? ""}`,
            className: `canvas-far-bar${tone === "done" ? " canvas-far-card-done" : ""}`,
            fill: color ?? undefined,
          },
          `M${n(x + 1)} ${n(y + CARD_RADIUS / 2)}h${BAR}v${n(height - CARD_RADIUS)}h${-BAR}z`
        )
        break
      }
      case "note":
        above.add(
          {
            key: `note-${item.data.color}`,
            className: `canvas-far-note canvas-shape-fill-${item.data.color}`,
          },
          roundedRect(x, y, width, height, NOTE_RADIUS)
        )
        break
      case "text":
        // Its words are a few pixels high far out: a line of their colour.
        above.add(
          {
            key: `text-${item.data.color}`,
            className: `canvas-far-text canvas-text canvas-text-${item.data.color}`,
          },
          roundedRect(
            x + 4,
            y + height * 0.3,
            Math.max(width - 8, 4),
            height * 0.4,
            2
          )
        )
        break
      case "shape": {
        const fill: ShapeFill = item.data.fill
        const border: ShapeBorder = item.data.border
        above.add(
          {
            key: `shape-${fill}-${border}`,
            className: `canvas-far-shape canvas-shape-fill-${fill} canvas-shape-border-${border}`,
          },
          shapeOutline(item.data.shape, x, y, width, height)
        )
        break
      }
      case "drawing": {
        const points = item.data.points.map(
          ([px, py]) => [x + px, y + py] as [number, number]
        )
        above.add(
          {
            key: `drawing-${item.data.color}-${item.data.size}`,
            className: `canvas-far-drawing canvas-text canvas-text-${item.data.color}`,
            strokeWidth: strokeWidth(item.data.size),
          },
          strokePath(points)
        )
        break
      }
    }
  }
  // The lines from middle to middle, over the sections, under the items, as
  // React Flow draws them.
  const centre = new Map(
    sized.map(({ item, width, height }) => [
      item.clientId,
      [item.x - left + width / 2, item.y - top + height / 2] as const,
    ])
  )
  const joins = new Groups()
  for (const line of lines) {
    const a = centre.get(line.source)
    const b = centre.get(line.target)
    if (!a || !b) continue
    joins.add(
      {
        key: `line-${line.color}`,
        className: `canvas-far-line canvas-connector canvas-connector-${line.color}`,
      },
      `M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}`
    )
  }
  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    paths: [
      ...below.paths(),
      ...joins.paths(),
      ...cards.paths(),
      ...bars.paths(),
      ...above.paths(),
    ],
  }
}

/** A rectangle in canvas units. */
export type Box = { x: number; y: number; width: number; height: number }

/**
 * The minimap's picture of a big canvas (#385, far-minimap.tsx): its items
 * as two paths, as React Flow's minimap draws them, filled boxes and the
 * frames of sections and drawings, so its cost does not grow with the
 * items on every frame of a move.
 */
export function miniMapView(
  items: readonly Item[],
  sizeOf: FarLooks["sizeOf"]
): { bounds: Box | null; boxes: string; frames: string } {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  const boxes: string[] = []
  const frames: string[] = []
  for (const item of items) {
    const { width, height } = sizeOf(item)
    left = Math.min(left, item.x)
    top = Math.min(top, item.y)
    right = Math.max(right, item.x + width)
    bottom = Math.max(bottom, item.y + height)
    const d = `M${n(item.x)} ${n(item.y)}h${n(width)}v${n(height)}h${n(-width)}z`
    if (item.kind === "section" || item.kind === "drawing") frames.push(d)
    else boxes.push(d)
  }
  return {
    bounds:
      items.length === 0
        ? null
        : { x: left, y: top, width: right - left, height: bottom - top },
    boxes: boxes.join(""),
    frames: frames.join(""),
  }
}

/**
 * What the minimap shows, as React Flow's does: the items and the view
 * together, fitted into the minimap's `size` with a margin, in canvas
 * units; and its `scale`, React Flow's canvas units per minimap pixel
 * (without the margin), by which a drag on it moves the view.
 */
export function miniMapBox(
  bounds: Box | null,
  view: Box,
  size: { width: number; height: number }
): Box & { scale: number } {
  const x0 = Math.min(bounds?.x ?? view.x, view.x)
  const y0 = Math.min(bounds?.y ?? view.y, view.y)
  const x1 = Math.max(
    bounds ? bounds.x + bounds.width : -Infinity,
    view.x + view.width
  )
  const y1 = Math.max(
    bounds ? bounds.y + bounds.height : -Infinity,
    view.y + view.height
  )
  const width = x1 - x0
  const height = y1 - y0
  const scale = Math.max(width / size.width, height / size.height)
  // React Flow's margin: 5 minimap pixels on each side.
  const offset = 5 * scale
  const viewWidth = scale * size.width
  const viewHeight = scale * size.height
  return {
    x: x0 - (viewWidth - width) / 2 - offset,
    y: y0 - (viewHeight - height) / 2 - offset,
    width: viewWidth + offset * 2,
    height: viewHeight + offset * 2,
    scale,
  }
}
