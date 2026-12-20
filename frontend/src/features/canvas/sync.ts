/**
 * The editor's unsaved changes (#217, spec 6.9) as pure functions.
 *
 * What the server has is the canvas query's data; what the user did since
 * and the server has not confirmed is an overlay on top of it, one entry per
 * card (by client_id, the node id on the canvas). The editor draws the cards
 * as `cardsOf(server items, overlay)`, so a reload of the canvas (focus, a
 * task changed elsewhere) never moves a card back: the overlay still lies on
 * the new data (spec 10).
 *
 * A save sends `buildBatch(...)` as one POST /canvases/{id}/changes. Each
 * entry carries a version, bumped on every change, and the batch remembers
 * the version it sent: once the server answers, `settle` drops only the
 * entries not changed since, so a card moved while its save was in flight
 * goes out again in the next batch.
 */
import type { components } from "@/lib/api"

export type ServerItem = components["schemas"]["CanvasItemRead"]
export type CanvasChanges = components["schemas"]["CanvasChanges"]
export type CanvasChangesResult = components["schemas"]["CanvasChangesResult"]

export type Geometry = {
  x: number
  y: number
  width: number
  height: number
  z: number
}

/** A task card as the editor draws it. id is null until the server has it. */
export type Card = Geometry & {
  clientId: string
  id: number | null
  taskId: number
}

/** A card's size limits, as the API checks them (spec 6.2). */
export const CARD_WIDTH = 240
export const CARD_HEIGHT = 112
export const CARD_MIN_WIDTH = 200
export const CARD_MAX_WIDTH = 480

export type Edit = {
  version: number
  /** A card added here: the task it shows. */
  taskId?: number
  /** Fields that differ from the server (all of them for an added card). */
  fields: Partial<Geometry>
  /** Taken off the canvas here. */
  removed: boolean
  /** The added card went out at least once: the server may have it. */
  sent: boolean
}

export type Overlay = ReadonlyMap<string, Edit>

export const emptyOverlay: Overlay = new Map()

function geometryOf(item: Geometry): Geometry {
  return {
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    z: item.z,
  }
}

/** A card added at `at`, on top of the others. */
export function addCard(
  overlay: Overlay,
  card: { clientId: string; taskId: number } & Geometry
): Overlay {
  const next = new Map(overlay)
  const before = overlay.get(card.clientId)
  next.set(card.clientId, {
    version: (before?.version ?? 0) + 1,
    taskId: card.taskId,
    fields: geometryOf(card),
    removed: false,
    sent: before?.sent ?? false,
  })
  return next
}

/** Moves or resizes cards: the fields given, the rest as they were. */
export function changeCards(
  overlay: Overlay,
  changes: { clientId: string; fields: Partial<Geometry> }[]
): Overlay {
  if (changes.length === 0) return overlay
  const next = new Map(overlay)
  for (const { clientId, fields } of changes) {
    const before = next.get(clientId)
    next.set(clientId, {
      version: (before?.version ?? 0) + 1,
      taskId: before?.taskId,
      fields: { ...before?.fields, ...fields },
      removed: before?.removed ?? false,
      sent: before?.sent ?? false,
    })
  }
  return next
}

/**
 * Takes cards off the canvas. A card added here that never went out is
 * simply forgotten: the server never heard of it.
 */
export function removeCards(overlay: Overlay, clientIds: string[]): Overlay {
  if (clientIds.length === 0) return overlay
  const next = new Map(overlay)
  for (const clientId of clientIds) {
    const before = next.get(clientId)
    if (before?.taskId !== undefined && !before.sent) {
      next.delete(clientId)
      continue
    }
    next.set(clientId, {
      version: (before?.version ?? 0) + 1,
      taskId: before?.taskId,
      fields: before?.fields ?? {},
      removed: true,
      sent: before?.sent ?? false,
    })
  }
  return next
}

/**
 * Forgets added cards of these tasks that the server does not have yet:
 * after a 409 (the task is on the canvas already, added in another tab) or
 * a 404 (the task was deleted), so the rest of the batch can go out.
 */
export function dropAddedCards(
  overlay: Overlay,
  items: readonly ServerItem[],
  taskIds: ReadonlySet<number>
): { overlay: Overlay; dropped: number } {
  const onServer = new Set(items.map((item) => item.client_id))
  const next = new Map(overlay)
  let dropped = 0
  for (const [clientId, edit] of overlay) {
    if (
      edit.taskId !== undefined &&
      taskIds.has(edit.taskId) &&
      !onServer.has(clientId)
    ) {
      next.delete(clientId)
      dropped += 1
    }
  }
  return { overlay: dropped === 0 ? overlay : next, dropped }
}

/** The task cards to draw: the server's, with the overlay laid on them. */
export function cardsOf(
  items: readonly ServerItem[],
  overlay: Overlay
): Card[] {
  const cards: Card[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (item.kind !== "task" || item.task_id === null) continue
    seen.add(item.client_id)
    const edit = overlay.get(item.client_id)
    if (edit?.removed) continue
    cards.push({
      ...geometryOf(item),
      ...edit?.fields,
      clientId: item.client_id,
      id: item.id,
      taskId: item.task_id,
    })
  }
  for (const [clientId, edit] of overlay) {
    if (seen.has(clientId) || edit.removed || edit.taskId === undefined) {
      continue
    }
    const fields = edit.fields
    cards.push({
      x: fields.x ?? 0,
      y: fields.y ?? 0,
      width: fields.width ?? CARD_WIDTH,
      height: fields.height ?? CARD_HEIGHT,
      z: fields.z ?? 0,
      clientId,
      id: null,
      taskId: edit.taskId,
    })
  }
  return cards
}

export type Batch = {
  /** The body of POST /canvases/{id}/changes; null when nothing is to go. */
  body: CanvasChanges | null
  /** Each entry the batch saves, with the version it saves. */
  covers: ReadonlyMap<string, number>
  /** The overlay to keep while the batch is out. */
  overlay: Overlay
}

/**
 * The next batch: cards to take off by id, cards to add, fields to change.
 *
 * - A removed card the server has goes out as a delete.
 * - A removed card whose add went out but whose id is not known yet (the
 *   answer was lost) goes out as that add again, which the server answers
 *   with the card it has (client_id makes a repeat safe); the delete waits
 *   for the next batch, once the id is known.
 * - An added card the server does not have goes out as a create, then
 *   counts as sent, unless another card of its task waits for that delete.
 * - Changed fields of a card the server has go out as an update.
 * - An entry for a card that is gone from the server (deleted with its
 *   task, or from another tab) and was not added here is dropped.
 */
export function buildBatch(
  items: readonly ServerItem[],
  overlay: Overlay
): Batch {
  const ids = new Map(items.map((item) => [item.client_id, item.id]))
  const create: NonNullable<NonNullable<CanvasChanges["items"]>["create"]> = []
  const update: NonNullable<NonNullable<CanvasChanges["items"]>["update"]> = []
  const del: number[] = []
  const covers = new Map<string, number>()
  const next = new Map(overlay)

  const createOf = (clientId: string, edit: Edit, taskId: number) => {
    const f = edit.fields
    create.push({
      kind: "task",
      client_id: clientId,
      task_id: taskId,
      x: f.x ?? 0,
      y: f.y ?? 0,
      width: f.width ?? CARD_WIDTH,
      height: f.height ?? CARD_HEIGHT,
      z: f.z ?? 0,
    })
    next.set(clientId, { ...edit, sent: true })
  }

  // Tasks whose card was taken off before the server's answer to its add
  // came back: the card's delete waits for its id, and another card of the
  // same task added meanwhile waits for that delete (a task is on a canvas
  // once: both adds in one batch would be a 409).
  const leaving = new Set<number>()
  for (const [clientId, edit] of overlay) {
    if (edit.removed && edit.sent && edit.taskId !== undefined) {
      if (!ids.has(clientId)) leaving.add(edit.taskId)
    }
  }

  for (const [clientId, edit] of overlay) {
    const id = ids.get(clientId)
    if (edit.removed) {
      if (id !== undefined) {
        del.push(id)
        covers.set(clientId, edit.version)
      } else if (edit.taskId !== undefined && edit.sent) {
        createOf(clientId, edit, edit.taskId)
      } else {
        next.delete(clientId)
      }
    } else if (id !== undefined) {
      if (Object.keys(edit.fields).length > 0) {
        update.push({ id, ...edit.fields })
      }
      covers.set(clientId, edit.version)
    } else if (edit.taskId !== undefined) {
      if (leaving.has(edit.taskId)) continue
      createOf(clientId, edit, edit.taskId)
      covers.set(clientId, edit.version)
    } else {
      next.delete(clientId)
    }
  }

  const empty = create.length === 0 && update.length === 0 && del.length === 0
  const items_: NonNullable<CanvasChanges["items"]> = {}
  if (del.length > 0) items_.delete = del
  if (create.length > 0) items_.create = create
  if (update.length > 0) items_.update = update
  return {
    body: empty ? null : { items: items_ },
    covers,
    overlay: next,
  }
}

/**
 * After the server saved a batch: drops each entry it covered, unless the
 * entry changed while the batch was out (a newer version goes next).
 */
export function settle(
  overlay: Overlay,
  covers: ReadonlyMap<string, number>
): Overlay {
  const next = new Map(overlay)
  for (const [clientId, version] of covers) {
    if (next.get(clientId)?.version === version) next.delete(clientId)
  }
  return next
}

/**
 * The canvas's items after a saved batch: those deleted gone, those created
 * or changed as the server saved them, those it skipped (gone from the
 * canvas already) gone too.
 */
export function applyResult(
  items: readonly ServerItem[],
  sent: CanvasChanges,
  result: CanvasChangesResult
): ServerItem[] {
  const gone = new Set([...(sent.items?.delete ?? []), ...result.skipped])
  const saved = new Map(result.items.map((item) => [item.id, item]))
  const kept = items
    .filter((item) => !gone.has(item.id))
    .map((item) => saved.get(item.id) ?? item)
  const known = new Set(kept.map((item) => item.id))
  return [...kept, ...result.items.filter((item) => !known.has(item.id))]
}

/** Whether anything is waiting to be saved. */
export function hasChanges(overlay: Overlay): boolean {
  return overlay.size > 0
}
