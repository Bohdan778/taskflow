/**
 * Copy, paste and Duplicate on the canvas (#225, spec 6.2) as pure
 * functions.
 *
 * A copy is a clip: the selected items, the contents of the selected
 * sections, and the lines between them, with their places relative to
 * the copy's top left corner. It goes to the system clipboard as JSON
 * text, so it can be pasted on another canvas, in another tab too.
 *
 * Pasted text may come from anywhere, so `parseClip` takes nothing on
 * trust: unknown kinds and broken values are dropped, sizes and texts are
 * brought within the API's limits (spec 8.2), and a section never nests
 * deeper than the API allows. The server checks it all again.
 *
 * A paste makes new items with new client_ids. A task card comes along
 * only if its task is not on this canvas yet: a task is on a canvas once.
 * What it pastes lies in no section, unless it came in a copied section.
 */
import {
  connectorData,
  type Connector,
  type ConnectorData,
} from "@/features/canvas/connectors"
import { DRAWING_POINTS_MAX, drawingData } from "@/features/canvas/drawings"
import {
  ITEM_TEXT_MAX,
  NOTE_MAX_WIDTH,
  noteData,
  textData,
} from "@/features/canvas/notes"
import { descendants } from "@/features/canvas/sections"
import { SHAPE_MIN_SIZE, shapeData } from "@/features/canvas/shapes"
import {
  CARD_MAX_WIDTH,
  CARD_MIN_WIDTH,
  SECTION_MIN_HEIGHT,
  SECTION_MIN_WIDTH,
  SECTION_NAME,
  sectionData,
  type Item,
} from "@/features/canvas/sync"

/** What marks clipboard text as a canvas copy. */
export const CLIP_MARK = "taskflow-canvas"
const CLIP_VERSION = 1

/** The API's limits (spec 8.2). */
export const ITEMS_MAX = 2000
export const LINES_MAX = 2000
const COORD_MAX = 1_000_000
const CARD_MIN_HEIGHT = 72
const NOTE_MIN_SIZE = 40
const SECTION_NAME_MAX = 100

/**
 * The biggest copy, as JSON text: it goes to the server in one batch, and
 * Caddy takes up to 16 MiB for one (#222); half of it leaves room for the
 * rest of the batch.
 */
export const CLIP_MAX_BYTES = 8 * 1024 * 1024

/** How far each paste of the same copy lands from the one before. */
export const PASTE_STEP = 24

type Common = {
  /** The item's client_id where it was copied: a parent and the lines name it. */
  key: string
  /** Relative to the clip's top left corner. */
  x: number
  y: number
  width: number
  height: number
  z: number
  /** The key of the copied section it lies in; null: none. */
  parent: string | null
}

export type ClipItem =
  | (Common & { kind: "task"; taskId: number })
  | (Common & {
      kind: "section"
      data: Extract<Item, { kind: "section" }>["data"]
      projectId: number | null
    })
  | (Common & { kind: "note"; data: Extract<Item, { kind: "note" }>["data"] })
  | (Common & { kind: "text"; data: Extract<Item, { kind: "text" }>["data"] })
  | (Common & { kind: "shape"; data: Extract<Item, { kind: "shape" }>["data"] })
  | (Common & {
      kind: "drawing"
      data: Extract<Item, { kind: "drawing" }>["data"]
    })

export type ClipLine = { source: string; target: string; data: ConnectorData }

export type Clip = {
  mark: typeof CLIP_MARK
  version: typeof CLIP_VERSION
  /** Tells copies apart: each paste of the same copy lands a step further. */
  id: string
  /** The canvas it was copied on, and where its top left corner lay there. */
  canvasId: number
  origin: { x: number; y: number }
  items: ClipItem[]
  lines: ClipLine[]
}

/**
 * A clip of the selected items: with every item the selected sections
 * hold, and the lines whose two ends are in it. Null when nothing is
 * selected.
 */
export function copyOf(
  items: readonly Item[],
  lines: readonly Connector[],
  selected: Iterable<string>,
  where: { canvasId: number; id: string }
): Clip | null {
  const byId = new Map(items.map((i) => [i.clientId, i]))
  const taken = new Set<string>()
  for (const id of selected) {
    const item = byId.get(id)
    if (!item) continue
    taken.add(id)
    if (item.kind === "section") {
      for (const inside of descendants(items, id)) taken.add(inside)
    }
  }
  if (taken.size === 0) return null
  const chosen = items.filter((i) => taken.has(i.clientId))
  const origin = {
    x: Math.min(...chosen.map((i) => i.x)),
    y: Math.min(...chosen.map((i) => i.y)),
  }
  const clipItems = chosen.map((item): ClipItem => {
    const common: Common = {
      key: item.clientId,
      x: item.x - origin.x,
      y: item.y - origin.y,
      width: item.width,
      height: item.height,
      z: item.z,
      parent:
        item.parent !== null && taken.has(item.parent) ? item.parent : null,
    }
    switch (item.kind) {
      case "task":
        return { ...common, kind: "task", taskId: item.taskId }
      case "section":
        return {
          ...common,
          kind: "section",
          data: item.data,
          projectId: item.projectId,
        }
      default:
        return { ...common, kind: item.kind, data: item.data } as ClipItem
    }
  })
  return {
    mark: CLIP_MARK,
    version: CLIP_VERSION,
    id: where.id,
    canvasId: where.canvasId,
    origin,
    items: clipItems,
    lines: lines
      .filter((l) => taken.has(l.source) && taken.has(l.target))
      .map((l) => ({ source: l.source, target: l.target, data: l.data })),
  }
}

/** The clip as clipboard text. */
export function clipText(clip: Clip): string {
  return JSON.stringify(clip)
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v)

const clamp = (v: number, min: number, max: number) =>
  Math.min(Math.max(v, min), max)

/**
 * At most `max` characters, as the API counts them (code points), never
 * cutting one in half: half of an emoji is text the server can't keep.
 */
export function cut(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join("")
}

/** Space trimmed from both ends as the API's strip() does (Python). */
function strip(text: string): string {
  const space = (c: string) => {
    const code = c.codePointAt(0)!
    return c.trim() === "" || (code >= 0x1c && code <= 0x1f) || code === 0x85
  }
  const chars = Array.from(text)
  let start = 0
  let end = chars.length
  while (start < end && space(chars[start])) start += 1
  while (end > start && space(chars[end - 1])) end -= 1
  return chars.slice(start, end).join("")
}

const id = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) > 0 && (v as number) <= 2_147_483_647

/** Sizes within what the API takes for the kind (spec 6.2, 6.6, 8.2). */
function sizeFor(kind: ClipItem["kind"], width: number, height: number) {
  switch (kind) {
    case "task":
      return {
        width: clamp(width, CARD_MIN_WIDTH, CARD_MAX_WIDTH),
        height: clamp(height, CARD_MIN_HEIGHT, COORD_MAX),
      }
    case "section":
      return {
        width: clamp(width, SECTION_MIN_WIDTH, COORD_MAX),
        height: clamp(height, SECTION_MIN_HEIGHT, COORD_MAX),
      }
    case "note":
      return {
        width: clamp(width, NOTE_MIN_SIZE, NOTE_MAX_WIDTH),
        height: clamp(height, NOTE_MIN_SIZE, COORD_MAX),
      }
    case "shape":
      return {
        width: clamp(width, SHAPE_MIN_SIZE, COORD_MAX),
        height: clamp(height, SHAPE_MIN_SIZE, COORD_MAX),
      }
    default:
      return {
        width: clamp(width, 1, COORD_MAX),
        height: clamp(height, 1, COORD_MAX),
      }
  }
}

/** One pasted item, checked; null when it cannot be one. */
function clipItemOf(raw: unknown): ClipItem | null {
  if (!isObject(raw)) return null
  const { key, x, y, width, height, z, parent, kind } = raw
  if (typeof key !== "string" || key.length === 0 || key.length > 100) {
    return null
  }
  if (![x, y, width, height].every(finite) || !Number.isInteger(z)) return null
  if (Math.abs(x as number) > COORD_MAX || Math.abs(y as number) > COORD_MAX) {
    return null
  }
  if ((width as number) <= 0 || (height as number) <= 0) return null
  const base = {
    key,
    x: x as number,
    y: y as number,
    z: clamp(z as number, -1_000_000, 1_000_000),
    parent: typeof parent === "string" ? parent : null,
  }
  const text = (s: string) => cut(s, ITEM_TEXT_MAX)
  switch (kind) {
    case "task":
      if (!id(raw.taskId)) return null
      return {
        ...base,
        ...sizeFor("task", width as number, height as number),
        kind: "task",
        taskId: raw.taskId,
      }
    case "section": {
      const data = sectionData(raw.data)
      const name = strip(cut(strip(data.name), SECTION_NAME_MAX))
      return {
        ...base,
        ...sizeFor("section", width as number, height as number),
        kind: "section",
        data: { ...data, name: name || SECTION_NAME },
        projectId: id(raw.projectId) ? raw.projectId : null,
      }
    }
    case "note": {
      const data = noteData(raw.data)
      return {
        ...base,
        ...sizeFor("note", width as number, height as number),
        kind: "note",
        data: { ...data, text: text(data.text) },
      }
    }
    case "text": {
      const data = textData(raw.data)
      return {
        ...base,
        ...sizeFor("text", width as number, height as number),
        kind: "text",
        data: { ...data, text: text(data.text) },
      }
    }
    case "shape": {
      const data = shapeData(raw.data)
      return {
        ...base,
        ...sizeFor("shape", width as number, height as number),
        kind: "shape",
        data: { ...data, text: text(data.text) },
      }
    }
    case "drawing": {
      const size = sizeFor("drawing", width as number, height as number)
      const data = drawingData(raw.data)
      if (data.points.length === 0 || data.points.length > DRAWING_POINTS_MAX)
        return null
      // Every point within the box, one decimal, as the API keeps them.
      const points = data.points.map(([px, py]): [number, number] => [
        Math.round(clamp(px, 0, size.width) * 10) / 10,
        Math.round(clamp(py, 0, size.height) * 10) / 10,
      ])
      if (points.length === 1) points.push(points[0])
      return { ...base, ...size, kind: "drawing", data: { ...data, points } }
    }
    default:
      return null
  }
}

/**
 * Clipboard text as a clip; null when it is not a canvas copy. Whatever is
 * broken is dropped or brought within the limits (see above).
 */
export function parseClip(text: string): Clip | null {
  if (text.length > CLIP_MAX_BYTES || !text.includes(CLIP_MARK)) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(raw) || raw.mark !== CLIP_MARK || raw.version !== CLIP_VERSION)
    return null
  if (!Array.isArray(raw.items) || raw.items.length > ITEMS_MAX) return null
  const origin = isObject(raw.origin) ? raw.origin : {}
  const items: ClipItem[] = []
  const keys = new Set<string>()
  for (const r of raw.items) {
    const item = clipItemOf(r)
    if (!item || keys.has(item.key)) continue
    keys.add(item.key)
    items.push(item)
  }
  // A parent must be a copied section, and never three deep: a section in
  // a section holds no section, and a section holding one lies in none.
  const byKey = new Map(items.map((i) => [i.key, i]))
  for (const item of items) {
    const parent = item.parent !== null ? byKey.get(item.parent) : undefined
    if (parent?.kind !== "section" || parent.key === item.key) {
      item.parent = null
    }
  }
  for (const item of items) {
    if (item.kind !== "section" || item.parent === null) continue
    const outer = byKey.get(item.parent)!
    const holdsSection = items.some(
      (i) => i.kind === "section" && i.parent === item.key
    )
    if (outer.parent !== null || holdsSection) item.parent = null
  }
  const lines: ClipLine[] = []
  if (Array.isArray(raw.lines)) {
    for (const l of raw.lines.slice(0, ITEMS_MAX)) {
      if (!isObject(l)) continue
      const { source, target } = l
      if (typeof source !== "string" || typeof target !== "string") continue
      if (!keys.has(source) || !keys.has(target) || source === target) continue
      const data = connectorData(l.data)
      lines.push({
        source,
        target,
        data: { ...data, label: cut(data.label, 100) },
      })
    }
  }
  return {
    mark: CLIP_MARK,
    version: CLIP_VERSION,
    id: typeof raw.id === "string" ? raw.id.slice(0, 100) : "",
    canvasId: id(raw.canvasId) ? raw.canvasId : 0,
    origin: {
      x: finite(origin.x) ? clamp(origin.x, -COORD_MAX, COORD_MAX) : 0,
      y: finite(origin.y) ? clamp(origin.y, -COORD_MAX, COORD_MAX) : 0,
    },
    items,
    lines,
  }
}

/** The size of the clip's items together. */
export function clipSize(clip: Clip): { width: number; height: number } {
  return {
    width: Math.max(0, ...clip.items.map((i) => i.x + i.width)),
    height: Math.max(0, ...clip.items.map((i) => i.y + i.height)),
  }
}

export type Pasted = {
  /** The new items, sections before what they hold. */
  items: Item[]
  lines: Connector[]
  /** Task cards left out: their tasks are on this canvas already, or unknown here. */
  skipped: number
}

/**
 * The items and lines a paste makes, with their top left corner at `at`:
 * new client_ids, the layers above `top` in the copied order (sections
 * keep theirs), cards of tasks `canAdd` refuses (on this canvas already,
 * or not known here) left out with their lines.
 */
export function pasteOf(
  clip: Clip,
  at: { x: number; y: number },
  options: {
    canAdd: (taskId: number) => boolean
    top: number
    newId: () => string
  }
): Pasted {
  const ids = new Map<string, string>()
  const seenTasks = new Set<number>()
  let skipped = 0
  const kept = clip.items.filter((item) => {
    if (item.kind !== "task") return true
    if (!options.canAdd(item.taskId) || seenTasks.has(item.taskId)) {
      skipped += 1
      return false
    }
    seenTasks.add(item.taskId)
    return true
  })
  for (const item of kept) ids.set(item.key, options.newId())
  // Layers in the copied order, over everything on the canvas.
  const order = kept
    .filter((i) => i.kind !== "section")
    .toSorted((a, b) => a.z - b.z)
  const layer = new Map(order.map((i, n) => [i.key, options.top + n]))
  const place = (v: number) =>
    clamp(Math.round(v * 10) / 10, -COORD_MAX, COORD_MAX)
  const items = kept
    // Sections first (outer ones before inner), so a parent comes first.
    .toSorted((a, b) => rank(a) - rank(b))
    .map((item): Item => {
      const base = {
        clientId: ids.get(item.key)!,
        id: null,
        x: place(at.x + item.x),
        y: place(at.y + item.y),
        width: item.width,
        height: item.height,
        z: layer.get(item.key) ?? 0,
        parent: item.parent !== null ? (ids.get(item.parent) ?? null) : null,
      }
      switch (item.kind) {
        case "task":
          return { ...base, kind: "task", taskId: item.taskId }
        case "section":
          return {
            ...base,
            kind: "section",
            data: item.data,
            projectId: item.projectId,
          }
        default:
          return { ...base, kind: item.kind, data: item.data } as Item
      }
    })
  const lines: Connector[] = clip.lines.flatMap((line) => {
    const source = ids.get(line.source)
    const target = ids.get(line.target)
    if (source === undefined || target === undefined) return []
    return [
      { clientId: options.newId(), id: null, source, target, data: line.data },
    ]
  })
  return { items, lines, skipped }
}

/** 0: a section in none, 1: a section in a section, 2: anything else. */
function rank(item: ClipItem): number {
  if (item.kind !== "section") return 2
  return item.parent === null ? 0 : 1
}

/**
 * Where a paste's top left corner goes. On the canvas it was copied on,
 * a step further than the copy (and each paste before) lay, while that
 * stays in view; anywhere else, in the middle of the view.
 */
export function pastePlace(
  clip: Clip,
  canvasId: number,
  times: number,
  view: { x: number; y: number; width: number; height: number }
): { x: number; y: number } {
  const size = clipSize(clip)
  if (clip.canvasId === canvasId) {
    const shift = PASTE_STEP * (times + 1)
    const at = { x: clip.origin.x + shift, y: clip.origin.y + shift }
    const inView =
      at.x < view.x + view.width &&
      at.x + size.width > view.x &&
      at.y < view.y + view.height &&
      at.y + size.height > view.y
    if (inView) return at
  }
  return {
    x: Math.round(view.x + view.width / 2 - size.width / 2),
    y: Math.round(view.y + view.height / 2 - size.height / 2),
  }
}
