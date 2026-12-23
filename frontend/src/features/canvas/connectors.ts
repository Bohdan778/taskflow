/**
 * Connectors (#221, spec 6.7): lines between two items of the canvas, as
 * pure functions, the same way sync.ts keeps the items.
 *
 * What the server has is the canvas query's `connectors`; what the user did
 * since is an overlay on top, one entry per connector by client_id (the
 * edge id on the canvas). A connector's ends are its items' client_ids: the
 * server's source_id and target_id are turned into them, and a new line goes
 * out with source_client_id and target_client_id, so it can be saved in the
 * same batch as a card it joins.
 *
 * A new line goes out once both its ends are on the server or created in
 * that batch; one whose end is gone (taken off here, or in another tab) is
 * forgotten. The server never changes a line's ends, only its data, and
 * takes a line off with either of its items.
 */
import { strokeHit } from "@/features/canvas/drawings"
import { shownRect } from "@/features/canvas/sections"
import type { Item } from "@/features/canvas/sync"
import type { components } from "@/lib/api"

export type ServerConnector = components["schemas"]["CanvasConnectorRead"]
export type ConnectorData = components["schemas"]["ConnectorData"]
type ServerItem = components["schemas"]["CanvasItemRead"]
type CanvasChanges = components["schemas"]["CanvasChanges"]
type CanvasChangesResult = components["schemas"]["CanvasChangesResult"]
type ConnectorChanges = NonNullable<CanvasChanges["connectors"]>
type ConnectorCreate = NonNullable<ConnectorChanges["create"]>[number]
type ConnectorUpdate = NonNullable<ConnectorChanges["update"]>[number]

export type Side = NonNullable<ConnectorData["source_side"]>
export type Arrows = ConnectorData["arrows"]
export type LineStyle = ConnectorData["line"]
export type ConnectorColor = ConnectorData["color"]

export const LABEL_MAX = 100

export const DEFAULT_CONNECTOR: ConnectorData = {
  arrows: "end",
  line: "solid",
  color: "default",
  label: "",
  source_side: null,
  target_side: null,
}

/**
 * The colors a line can have, by name: the server keeps the name, and the
 * theme gives each its shade (canvas-editor.css), so the dark theme shows
 * its own and not the light one's hex (spec 6.6).
 */
export const CONNECTOR_COLORS: readonly {
  value: ConnectorColor
  name: string
}[] = [
  { value: "default", name: "Default" },
  { value: "blue", name: "Blue" },
  { value: "green", name: "Green" },
  { value: "amber", name: "Amber" },
  { value: "red", name: "Red" },
  { value: "violet", name: "Violet" },
  { value: "pink", name: "Pink" },
  { value: "teal", name: "Teal" },
  { value: "slate", name: "Slate" },
]

/** A line as the editor draws it. */
export type Connector = {
  clientId: string
  /** null until the server has it. */
  id: number | null
  /** The client_ids of its items. */
  source: string
  target: string
  data: ConnectorData
}

export type ConnectorEdit = {
  version: number
  /** A line made here: the client_ids of its items. */
  added?: { source: string; target: string }
  /** Its data, if it differs from the server's (always, for a new line). */
  data?: ConnectorData
  /** Taken off here. */
  removed: boolean
  /** The new line went out at least once: the server may have it. */
  sent: boolean
}

export type ConnectorOverlay = ReadonlyMap<string, ConnectorEdit>

export const emptyConnectors: ConnectorOverlay = new Map()

const SIDES: readonly Side[] = ["top", "right", "bottom", "left"]
const ARROWS: readonly Arrows[] = ["end", "both", "none"]

/**
 * The server's data with the defaults filled in, for a line saved before
 * a field existed (or written past the API).
 */
export function connectorData(data: unknown): ConnectorData {
  const d = (data ?? {}) as Partial<ConnectorData>
  const side = (s: unknown): Side | null =>
    SIDES.includes(s as Side) ? (s as Side) : null
  return {
    arrows: ARROWS.includes(d.arrows as Arrows) ? d.arrows! : "end",
    line: d.line === "dashed" ? "dashed" : "solid",
    color: CONNECTOR_COLORS.some((c) => c.value === d.color)
      ? d.color!
      : "default",
    label: typeof d.label === "string" ? d.label : "",
    source_side: side(d.source_side),
    target_side: side(d.target_side),
  }
}

/** A new line from one item to another. */
export function addConnector(
  overlay: ConnectorOverlay,
  line: {
    clientId: string
    source: string
    target: string
    data?: Partial<ConnectorData>
  }
): ConnectorOverlay {
  const next = new Map(overlay)
  const before = overlay.get(line.clientId)
  next.set(line.clientId, {
    version: (before?.version ?? 0) + 1,
    added: { source: line.source, target: line.target },
    data: { ...DEFAULT_CONNECTOR, ...line.data },
    removed: false,
    sent: before?.sent ?? false,
  })
  return next
}

/** A line's new look: its data, whole. */
export function changeConnector(
  overlay: ConnectorOverlay,
  clientId: string,
  data: ConnectorData
): ConnectorOverlay {
  const next = new Map(overlay)
  const before = overlay.get(clientId)
  next.set(clientId, {
    ...before,
    version: (before?.version ?? 0) + 1,
    data,
    removed: before?.removed ?? false,
    sent: before?.sent ?? false,
  })
  return next
}

/**
 * Takes lines off. A line made here that never went out is simply
 * forgotten: the server never heard of it.
 */
export function removeConnectors(
  overlay: ConnectorOverlay,
  clientIds: readonly string[]
): ConnectorOverlay {
  if (clientIds.length === 0) return overlay
  const next = new Map(overlay)
  for (const clientId of clientIds) {
    const before = next.get(clientId)
    if (before?.added && !before.sent) {
      next.delete(clientId)
      continue
    }
    next.set(clientId, {
      ...before,
      version: (before?.version ?? 0) + 1,
      removed: true,
      sent: before?.sent ?? false,
    })
  }
  return next
}

/**
 * Puts lines back as they were (#225, Undo and Redo), each as a line made
 * here with its data: a create if the server no longer has it, an update of
 * its data if it does. As with items, one the server has counts as sent.
 */
export function restoreConnectors(
  overlay: ConnectorOverlay,
  serverConnectors: readonly ServerConnector[],
  lines: readonly Connector[]
): ConnectorOverlay {
  if (lines.length === 0) return overlay
  const onServer = new Set(serverConnectors.map((c) => c.client_id))
  const next = new Map(overlay)
  for (const line of lines) {
    const before = next.get(line.clientId)
    next.set(line.clientId, {
      version: (before?.version ?? 0) + 1,
      added: { source: line.source, target: line.target },
      data: line.data,
      removed: false,
      sent: (before?.sent ?? false) || onServer.has(line.clientId),
    })
  }
  return next
}

/**
 * The lines to draw: the server's, with the overlay laid on them, each only
 * while both its items are drawn (`drawn`: their client_ids).
 */
export function connectorsOf(
  items: readonly ServerItem[],
  connectors: readonly ServerConnector[],
  overlay: ConnectorOverlay,
  drawn: ReadonlySet<string>
): Connector[] {
  const clientIdOf = new Map(items.map((i) => [i.id, i.client_id]))
  const lines: Connector[] = []
  const seen = new Set<string>()
  const shown = (line: Connector) =>
    drawn.has(line.source) && drawn.has(line.target)
  for (const c of connectors) {
    seen.add(c.client_id)
    const edit = overlay.get(c.client_id)
    const source = clientIdOf.get(c.source_id)
    const target = clientIdOf.get(c.target_id)
    if (edit?.removed || source === undefined || target === undefined) continue
    const line = {
      clientId: c.client_id,
      id: c.id,
      source,
      target,
      data: edit?.data ?? connectorData(c.data),
    }
    if (shown(line)) lines.push(line)
  }
  for (const [clientId, edit] of overlay) {
    if (seen.has(clientId) || edit.removed || !edit.added) continue
    const line = {
      clientId,
      id: null,
      ...edit.added,
      data: edit.data ?? DEFAULT_CONNECTOR,
    }
    if (shown(line)) lines.push(line)
  }
  return lines
}

/** The lines with an end on one of these items. */
export function attachedTo(
  lines: readonly Connector[],
  items: ReadonlySet<string>
): string[] {
  return lines
    .filter((l) => items.has(l.source) || items.has(l.target))
    .map((l) => l.clientId)
}

export type ConnectorBatch = {
  /** The connectors part of the next batch; null when nothing is to go. */
  body: ConnectorChanges | null
  /** Each entry the batch saves, with the version it saves. */
  covers: ReadonlyMap<string, number>
  /** The overlay to keep while the batch is out. */
  overlay: ConnectorOverlay
}

/**
 * The connectors part of the next batch.
 *
 * - `items`: the server's items; `creating`: the client_ids of the items the
 *   same batch creates; `waiting`: those added here that go in a later one.
 * - A removed line the server has goes out as a delete. One whose create
 *   went out but whose id is not known yet goes out as that create again
 *   (the server answers with the line it has), and the delete waits.
 * - A new line goes out as a create once both its items are on the server
 *   or in `creating`; with one in `waiting` it waits too; with one gone it
 *   is forgotten.
 * - A changed line the server has goes out as an update of its data.
 * - An entry for a line gone from the server (taken off with its item, or
 *   in another tab) that was not made here is dropped.
 */
export function buildConnectorBatch(
  items: readonly ServerItem[],
  connectors: readonly ServerConnector[],
  overlay: ConnectorOverlay,
  creating: ReadonlySet<string>,
  waiting: ReadonlySet<string>
): ConnectorBatch {
  const ids = new Map(connectors.map((c) => [c.client_id, c.id]))
  const onServer = new Set(items.map((i) => i.client_id))
  const create: ConnectorCreate[] = []
  const update: ConnectorUpdate[] = []
  const del: number[] = []
  const covers = new Map<string, number>()
  const next = new Map(overlay)

  const ends = (added: { source: string; target: string }) => {
    const all = [added.source, added.target]
    if (all.every((e) => onServer.has(e) || creating.has(e))) return "ready"
    if (all.every((e) => onServer.has(e) || creating.has(e) || waiting.has(e)))
      return "wait"
    return "gone"
  }
  const createOf = (clientId: string, edit: ConnectorEdit) => {
    create.push({
      client_id: clientId,
      source_client_id: edit.added!.source,
      target_client_id: edit.added!.target,
      data: edit.data ?? DEFAULT_CONNECTOR,
    })
    next.set(clientId, { ...edit, sent: true })
  }

  for (const [clientId, edit] of overlay) {
    const id = ids.get(clientId)
    if (edit.removed) {
      if (id !== undefined) {
        del.push(id)
        covers.set(clientId, edit.version)
      } else if (edit.added && edit.sent && ends(edit.added) === "ready") {
        createOf(clientId, edit)
      } else {
        next.delete(clientId)
      }
    } else if (id !== undefined) {
      if (edit.data) update.push({ id, data: edit.data })
      covers.set(clientId, edit.version)
    } else if (edit.added) {
      const state = ends(edit.added)
      if (state === "wait") continue
      if (state === "gone") {
        next.delete(clientId)
        continue
      }
      createOf(clientId, edit)
      covers.set(clientId, edit.version)
    } else {
      next.delete(clientId)
    }
  }

  const empty = create.length === 0 && update.length === 0 && del.length === 0
  const body: ConnectorChanges = {}
  if (del.length > 0) body.delete = del
  if (create.length > 0) body.create = create
  if (update.length > 0) body.update = update
  return { body: empty ? null : body, covers, overlay: next }
}

/**
 * After the server saved a batch: drops each entry it covered, unless the
 * entry changed while the batch was out (a newer version goes next).
 */
export function settleConnectors(
  overlay: ConnectorOverlay,
  covers: ReadonlyMap<string, number>
): ConnectorOverlay {
  const next = new Map(overlay)
  for (const [clientId, version] of covers) {
    if (next.get(clientId)?.version === version) next.delete(clientId)
  }
  return next
}

/**
 * The canvas's lines after a saved batch, given its items after it: those
 * deleted or skipped gone, those created, repeated or changed as the server
 * saved them, and those whose item is gone taken with it (the cascade).
 */
export function applyConnectorResult(
  connectors: readonly ServerConnector[],
  items: readonly ServerItem[],
  sent: CanvasChanges,
  result: CanvasChangesResult
): ServerConnector[] {
  const gone = new Set([
    ...(sent.connectors?.delete ?? []),
    ...(result.skipped_connectors ?? []),
  ])
  const itemIds = new Set(items.map((i) => i.id))
  const saved = new Map((result.connectors ?? []).map((c) => [c.id, c]))
  const kept = connectors
    .filter((c) => !gone.has(c.id))
    .map((c) => saved.get(c.id) ?? c)
  const known = new Set(kept.map((c) => c.id))
  return [
    ...kept,
    ...(result.connectors ?? []).filter((c) => !known.has(c.id)),
  ].filter((c) => itemIds.has(c.source_id) && itemIds.has(c.target_id))
}

/** The side of `from` that faces `to`, by their middles. */
export function facingSide(
  from: { x: number; y: number; width: number; height: number },
  to: { x: number; y: number; width: number; height: number }
): Side {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2)
  const dy = to.y + to.height / 2 - (from.y + from.height / 2)
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left"
  return dy >= 0 ? "bottom" : "top"
}

type Rect = { x: number; y: number; width: number; height: number }

const OPPOSITE: Record<Side, Side> = {
  top: "bottom",
  right: "left",
  bottom: "top",
  left: "right",
}

/** Whether `to` lies wholly beyond `side` of `from`, clear of it. */
function faces(from: Rect, side: Side, to: Rect): boolean {
  switch (side) {
    case "right":
      return to.x >= from.x + from.width
    case "left":
      return to.x + to.width <= from.x
    case "bottom":
      return to.y >= from.y + from.height
    case "top":
      return to.y + to.height <= from.y
  }
}

/**
 * The sides a line meets its two items on, as they lie now (#410), so it
 * follows them as they move and never turns back under one of them (the
 * items are drawn over the lines).
 *
 * - A side picked when the line was made (a drag from that handle) holds
 *   while the other item lies wholly beyond it. Once it does not, the line
 *   would leave that side, turn back and run under its own item: the side
 *   lets go, and the end goes where a free one would. The data keeps the
 *   picked side, so it holds again once the items are back.
 * - A free end facing a held one takes the side opposite it, toward it.
 * - Two free ends take the sides across the widest gap between the items:
 *   a wide item with another right above it meets it at its top, though
 *   their middles are farther apart across than down. Items that overlap
 *   keep a picked side and go by their middles (facingSide) for the rest.
 */
export function connectorSides(
  source: Rect,
  target: Rect,
  picked: { source: Side | null; target: Side | null }
): { source: Side; target: Side } {
  const held = {
    source:
      picked.source !== null && faces(source, picked.source, target)
        ? picked.source
        : null,
    target:
      picked.target !== null && faces(target, picked.target, source)
        ? picked.target
        : null,
  }
  if (held.source !== null && held.target !== null)
    return { source: held.source, target: held.target }
  if (held.source !== null)
    return { source: held.source, target: OPPOSITE[held.source] }
  if (held.target !== null)
    return { source: OPPOSITE[held.target], target: held.target }

  const gapX = Math.max(
    target.x - (source.x + source.width),
    source.x - (target.x + target.width)
  )
  const gapY = Math.max(
    target.y - (source.y + source.height),
    source.y - (target.y + target.height)
  )
  if (gapX < 0 && gapY < 0) {
    // On top of each other no side faces the other one: a picked side
    // stays, as none would do better.
    return {
      source: picked.source ?? facingSide(source, target),
      target: picked.target ?? facingSide(target, source),
    }
  }
  const middle = (r: Rect) => ({
    x: r.x + r.width / 2,
    y: r.y + r.height / 2,
  })
  const a = middle(source)
  const b = middle(target)
  if (gapX >= gapY) {
    return b.x >= a.x
      ? { source: "right", target: "left" }
      : { source: "left", target: "right" }
  }
  return b.y >= a.y
    ? { source: "bottom", target: "top" }
    : { source: "top", target: "bottom" }
}

/** How near a stroke's line a point counts as on it, in canvas pixels. */
const STROKE_REACH = 6

/**
 * The item under a point of the canvas that a line there would join: a
 * card, a note or a text before a section, a section inside another before
 * the outer one. A pencil stroke (#224) is there only on its line: the
 * empty rest of its box lets the point through to what lies under it, as
 * it does for the pointer.
 * Items in `hidden` (in a collapsed section) are not there.
 */
export function itemUnder(
  items: readonly Item[],
  hidden: ReadonlySet<string>,
  point: { x: number; y: number }
): Item | undefined {
  const rank = (i: Item) =>
    i.kind !== "section" ? 2 : i.parent !== null ? 1 : 0
  return items
    .filter((i) => {
      if (hidden.has(i.clientId)) return false
      if (i.kind === "drawing") return strokeHit(i, point, point, STROKE_REACH)
      const r = shownRect(i)
      return (
        point.x >= r.x &&
        point.x <= r.x + r.width &&
        point.y >= r.y &&
        point.y <= r.y + r.height
      )
    })
    .toSorted((a, b) => rank(b) - rank(a) || b.z - a.z)[0]
}
