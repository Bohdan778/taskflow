/**
 * The editor's unsaved changes (#217, spec 6.9) as pure functions.
 *
 * What the server has is the canvas query's data; what the user did since
 * and the server has not confirmed is an overlay on top of it, one entry per
 * item (by client_id, the node id on the canvas): a task card or, from #218,
 * a section, from #222 a note or a text, from #223 a shape, from #224 a
 * drawing. The editor draws the items as `itemsOf(server items, overlay)`,
 * so a reload of the canvas (focus, a task changed elsewhere) never moves an
 * item back: the overlay still lies on the new data (spec 10).
 *
 * An item's section is its parent's client_id (null: none). The server's
 * parent_id is turned into one, and a change of section goes out as
 * parent_client_id, so a section and the cards put in it can be saved in one
 * batch, before the section has an id.
 *
 * A save sends `buildBatch(...)` as one POST /canvases/{id}/changes. Each
 * entry carries a version, bumped on every change, and the batch remembers
 * the version it sent: once the server answers, `settle` drops only the
 * entries not changed since, so a card moved while its save was in flight
 * goes out again in the next batch.
 */
import {
  noteData,
  NOTE_MIN_HEIGHT,
  NOTE_MIN_WIDTH,
  TEXT_MIN_HEIGHT,
  TEXT_MIN_WIDTH,
  textData,
  type NoteData,
  type TextData,
} from "@/features/canvas/notes"
import {
  SHAPE_HEIGHT,
  SHAPE_MIN_SIZE,
  SHAPE_WIDTH,
  shapeData,
  type ShapeData,
} from "@/features/canvas/shapes"
import { drawingData, type Stroke } from "@/features/canvas/drawings"
import type { components } from "@/lib/api"

export type ServerItem = components["schemas"]["CanvasItemRead"]
export type CanvasChanges = components["schemas"]["CanvasChanges"]
export type CanvasChangesResult = components["schemas"]["CanvasChangesResult"]
export type SectionData = components["schemas"]["SectionData"]
type ItemChanges = NonNullable<CanvasChanges["items"]>
type ItemCreate = NonNullable<ItemChanges["create"]>[number]
type ItemUpdate = NonNullable<ItemChanges["update"]>[number]

export type Geometry = {
  x: number
  y: number
  width: number
  height: number
  z: number
}

type ItemBase = Geometry & {
  clientId: string
  /** null until the server has it. */
  id: number | null
  /** The client_id of the section it lies in; null: none. */
  parent: string | null
}

/** A task card as the editor draws it. */
export type Card = ItemBase & { kind: "task"; taskId: number }

/**
 * A section (spec 6.3) as the editor draws it. With projectId, a project
 * section (#219, spec 6.5): its name and colour are the project's. The
 * editor marks a section `closed` when it may take no task card (its
 * project is archived).
 */
export type Section = ItemBase & {
  kind: "section"
  data: SectionData
  projectId: number | null
  closed?: boolean
}

/** A note (#222, spec 6.6): a coloured sticker with text. */
export type Note = ItemBase & { kind: "note"; data: Required<NoteData> }

/** A text (#222, spec 6.6): a caption without a background. */
export type Text = ItemBase & { kind: "text"; data: Required<TextData> }

/** A shape (#223, spec 6.6): as big as the user drew it, text inside. */
export type Shape = ItemBase & { kind: "shape"; data: Required<ShapeData> }

/** A pencil stroke (#224, spec 6.6): its box and its points in it. */
export type Drawing = ItemBase & { kind: "drawing"; data: Stroke }

export type Item = Card | Section | Note | Text | Shape | Drawing

/** The kinds of item that are only drawn on the canvas, with no task. */
export type ElementKind = "note" | "text" | "shape" | "drawing"

/** What a note, a text, a shape or a drawing keeps. */
export type ElementData =
  Required<NoteData> | Required<TextData> | Required<ShapeData> | Stroke

/** What an edit can change: the place, the section, an item's data. */
export type Fields = Partial<Geometry> & {
  parent?: string | null
  data?: SectionData | ElementData
}

/** A card's size limits, as the API checks them (spec 6.2). */
export const CARD_WIDTH = 240
export const CARD_HEIGHT = 112
export const CARD_MIN_WIDTH = 200
export const CARD_MAX_WIDTH = 480

/** A section's size limits and the size of one made by a click (spec 6.3). */
export const SECTION_MIN_WIDTH = 160
export const SECTION_MIN_HEIGHT = 96
export const SECTION_WIDTH = 480
export const SECTION_HEIGHT = 320
export const SECTION_NAME = "Section"

/**
 * The size a section or a shape (#223) takes from its corner handle: whole
 * pixels, never under its kind's smallest. The handle is at the bottom
 * right, so the place stays as it was.
 */
export function resizedTo(
  kind: "section" | "shape",
  size: { width: number; height: number }
): { width: number; height: number } {
  const min =
    kind === "shape"
      ? { width: SHAPE_MIN_SIZE, height: SHAPE_MIN_SIZE }
      : { width: SECTION_MIN_WIDTH, height: SECTION_MIN_HEIGHT }
  return {
    width: Math.max(min.width, Math.round(size.width)),
    height: Math.max(min.height, Math.round(size.height)),
  }
}

export type Edit = {
  version: number
  /** A card added here: the task it shows. */
  taskId?: number
  /** A section added here. */
  section?: true
  /** The project of a project section added here. */
  projectId?: number
  /** A note or a text (#222), a shape (#223) or a drawing (#224) added here. */
  element?: ElementKind
  /** Fields that differ from the server (all of them for an added item). */
  fields: Fields
  /** Taken off the canvas here. */
  removed: boolean
  /** The added card went out at least once: the server may have it. */
  sent: boolean
}

export type Overlay = ReadonlyMap<string, Edit>

export const emptyOverlay: Overlay = new Map()

/** Whether the entry adds an item (the server may not have it yet). */
function isAdded(edit: Edit | undefined): boolean {
  return (
    edit !== undefined &&
    (edit.taskId !== undefined || !!edit.section || !!edit.element)
  )
}

function geometryOf(item: Geometry): Geometry {
  return {
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    z: item.z,
  }
}

/** A card added at `at`, on top of the others, in a section or none. */
export function addCard(
  overlay: Overlay,
  card: { clientId: string; taskId: number; parent?: string | null } & Geometry
): Overlay {
  const next = new Map(overlay)
  const before = overlay.get(card.clientId)
  next.set(card.clientId, {
    version: (before?.version ?? 0) + 1,
    taskId: card.taskId,
    // No section is the default: left out, so a later update of the added
    // card does not send it again.
    fields: {
      ...geometryOf(card),
      ...(card.parent ? { parent: card.parent } : {}),
    },
    removed: false,
    sent: before?.sent ?? false,
  })
  return next
}

/** A new section, in a section or none. */
export function addSection(
  overlay: Overlay,
  section: {
    clientId: string
    parent: string | null
    data: SectionData
    /** A project section's project. */
    projectId?: number | null
  } & Geometry
): Overlay {
  const next = new Map(overlay)
  const before = overlay.get(section.clientId)
  next.set(section.clientId, {
    version: (before?.version ?? 0) + 1,
    section: true,
    ...(section.projectId != null ? { projectId: section.projectId } : {}),
    fields: {
      ...geometryOf(section),
      ...(section.parent ? { parent: section.parent } : {}),
      data: section.data,
    },
    removed: false,
    sent: before?.sent ?? false,
  })
  return next
}

/** A new note or text (#222), shape (#223) or drawing (#224), in a section or none. */
export function addElement(
  overlay: Overlay,
  element: {
    clientId: string
    kind: ElementKind
    parent: string | null
    data: ElementData
  } & Geometry
): Overlay {
  const next = new Map(overlay)
  const before = overlay.get(element.clientId)
  next.set(element.clientId, {
    version: (before?.version ?? 0) + 1,
    element: element.kind,
    fields: {
      ...geometryOf(element),
      ...(element.parent ? { parent: element.parent } : {}),
      data: element.data,
    },
    removed: false,
    sent: before?.sent ?? false,
  })
  return next
}

/**
 * Moves, resizes, puts in a section or renames items: the fields given,
 * the rest as they were.
 */
export function changeItems(
  overlay: Overlay,
  changes: { clientId: string; fields: Fields }[]
): Overlay {
  if (changes.length === 0) return overlay
  const next = new Map(overlay)
  for (const { clientId, fields } of changes) {
    const before = next.get(clientId)
    next.set(clientId, {
      ...before,
      version: (before?.version ?? 0) + 1,
      fields: { ...before?.fields, ...fields },
      removed: before?.removed ?? false,
      sent: before?.sent ?? false,
    })
  }
  return next
}

/** The cards' own name for changeItems (#217). */
export const changeCards = changeItems

/**
 * Takes items off the canvas. An item added here that never went out is
 * simply forgotten: the server never heard of it.
 */
export function removeItems(overlay: Overlay, clientIds: string[]): Overlay {
  if (clientIds.length === 0) return overlay
  const next = new Map(overlay)
  for (const clientId of clientIds) {
    const before = next.get(clientId)
    if (isAdded(before) && !before!.sent) {
      next.delete(clientId)
      continue
    }
    next.set(clientId, {
      ...before,
      version: (before?.version ?? 0) + 1,
      fields: before?.fields ?? {},
      removed: true,
      sent: before?.sent ?? false,
    })
  }
  return next
}

/** The cards' own name for removeItems (#217). */
export const removeCards = removeItems

/**
 * Puts items back as they were (#225, Undo and Redo): each one whole, as
 * an added item, so it goes out as a create if the server no longer has it
 * (its delete went out) and as an update of every field if it still does.
 * `serverItems` says which the server has: an entry for one of those counts
 * as sent, so taking it off again sends a delete and never just forgets it.
 */
export function restoreItems(
  overlay: Overlay,
  serverItems: readonly ServerItem[],
  items: readonly Item[]
): Overlay {
  if (items.length === 0) return overlay
  const onServer = new Set(serverItems.map((i) => i.client_id))
  const next = new Map(overlay)
  for (const item of items) {
    const before = next.get(item.clientId)
    const added: Pick<Edit, "taskId" | "section" | "projectId" | "element"> =
      item.kind === "task"
        ? { taskId: item.taskId }
        : item.kind === "section"
          ? {
              section: true,
              ...(item.projectId !== null ? { projectId: item.projectId } : {}),
            }
          : { element: item.kind }
    next.set(item.clientId, {
      version: (before?.version ?? 0) + 1,
      ...added,
      fields: {
        ...geometryOf(item),
        parent: item.parent,
        ...(item.kind === "task" ? {} : { data: item.data }),
      },
      removed: false,
      sent: (before?.sent ?? false) || onServer.has(item.clientId),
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

/** The kinds of the server's items the editor draws, besides task cards. */
const DRAWN: ReadonlySet<string> = new Set([
  "section",
  "note",
  "text",
  "shape",
  "drawing",
])

/** A section's data with anything missing at its default. */
export function sectionData(data: unknown): SectionData {
  const d = (data ?? {}) as Partial<SectionData>
  return {
    name: typeof d.name === "string" ? d.name : SECTION_NAME,
    collapsed: d.collapsed === true,
  }
}

/**
 * The items to draw, cards and sections: the server's, with the overlay
 * laid on them. Items of kinds this editor does not draw yet are left out.
 */
export function itemsOf(
  items: readonly ServerItem[],
  overlay: Overlay
): Item[] {
  const clientIdOf = new Map(items.map((item) => [item.id, item.client_id]))
  const drawn: Item[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const isCard = item.kind === "task" && item.task_id !== null
    if (!isCard && !DRAWN.has(item.kind)) continue
    seen.add(item.client_id)
    const edit = overlay.get(item.client_id)
    if (edit?.removed) continue
    const { data, parent, ...geometry } = edit?.fields ?? {}
    const base = {
      ...geometryOf(item),
      ...geometry,
      clientId: item.client_id,
      id: item.id,
      parent:
        parent !== undefined
          ? parent
          : item.parent_id === null
            ? null
            : (clientIdOf.get(item.parent_id) ?? null),
    }
    if (isCard) {
      drawn.push({ ...base, kind: "task", taskId: item.task_id! })
    } else if (item.kind === "note") {
      drawn.push({
        ...base,
        kind: "note",
        data: (data as Note["data"] | undefined) ?? noteData(item.data),
      })
    } else if (item.kind === "text") {
      drawn.push({
        ...base,
        kind: "text",
        data: (data as Text["data"] | undefined) ?? textData(item.data),
      })
    } else if (item.kind === "shape") {
      drawn.push({
        ...base,
        kind: "shape",
        data: (data as Shape["data"] | undefined) ?? shapeData(item.data),
      })
    } else if (item.kind === "drawing") {
      drawn.push({
        ...base,
        kind: "drawing",
        data: (data as Drawing["data"] | undefined) ?? drawingData(item.data),
      })
    } else {
      drawn.push({
        ...base,
        kind: "section",
        data: (data as SectionData | undefined) ?? sectionData(item.data),
        projectId: item.project_id,
      })
    }
  }
  for (const [clientId, edit] of overlay) {
    if (seen.has(clientId) || edit.removed || !isAdded(edit)) continue
    const f = edit.fields
    const base = {
      x: f.x ?? 0,
      y: f.y ?? 0,
      z: f.z ?? 0,
      clientId,
      id: null,
      parent: f.parent ?? null,
    }
    if (edit.taskId !== undefined) {
      drawn.push({
        ...base,
        kind: "task",
        taskId: edit.taskId,
        width: f.width ?? CARD_WIDTH,
        height: f.height ?? CARD_HEIGHT,
      })
    } else if (edit.element === "note") {
      drawn.push({
        ...base,
        kind: "note",
        width: f.width ?? NOTE_MIN_WIDTH,
        height: f.height ?? NOTE_MIN_HEIGHT,
        data: noteData(f.data),
      })
    } else if (edit.element === "text") {
      drawn.push({
        ...base,
        kind: "text",
        width: f.width ?? TEXT_MIN_WIDTH,
        height: f.height ?? TEXT_MIN_HEIGHT,
        data: textData(f.data),
      })
    } else if (edit.element === "shape") {
      drawn.push({
        ...base,
        kind: "shape",
        width: f.width ?? SHAPE_WIDTH,
        height: f.height ?? SHAPE_HEIGHT,
        data: shapeData(f.data),
      })
    } else if (edit.element === "drawing") {
      drawn.push({
        ...base,
        kind: "drawing",
        width: f.width ?? 1,
        height: f.height ?? 1,
        data: drawingData(f.data),
      })
    } else {
      drawn.push({
        ...base,
        kind: "section",
        width: f.width ?? SECTION_WIDTH,
        height: f.height ?? SECTION_HEIGHT,
        data: (f.data as SectionData | undefined) ?? sectionData(undefined),
        projectId: edit.projectId ?? null,
      })
    }
  }
  // A section gone from the canvas (removed in another tab) holds nothing:
  // its items lie in none, as the server saves them.
  const sections = new Set(
    drawn.filter((i) => i.kind === "section").map((i) => i.clientId)
  )
  return drawn.map((i) =>
    i.parent !== null && !sections.has(i.parent) ? { ...i, parent: null } : i
  )
}

/**
 * Takes back the sections' moves into or out of sections, after the server
 * refused the nesting (409-like 422 section_nesting): another tab nested
 * the sections meanwhile, so these moves would make them three deep. The
 * sections stay where the server has them, which is always within the
 * rule; their other changes, and every card's, still go out.
 */
export function dropSectionMoves(
  items: readonly ServerItem[],
  overlay: Overlay
): { overlay: Overlay; dropped: number } {
  const sections = new Set(
    items.filter((i) => i.kind === "section").map((i) => i.client_id)
  )
  const next = new Map(overlay)
  let dropped = 0
  for (const [clientId, edit] of overlay) {
    if (edit.fields.parent === undefined) continue
    if (!edit.section && !sections.has(clientId)) continue
    const fields = { ...edit.fields }
    delete fields.parent
    dropped += 1
    if (!isAdded(edit) && !edit.removed && Object.keys(fields).length === 0) {
      next.delete(clientId)
    } else {
      next.set(clientId, { ...edit, version: edit.version + 1, fields })
    }
  }
  return { overlay: dropped === 0 ? overlay : next, dropped }
}

/**
 * Makes the project sections added here that the server does not have yet
 * plain ones, after a 404 for their project (deleted meanwhile; those of
 * the projects still in `projects`, when given, stay): as the
 * server does with a project's sections when it is deleted, they keep the
 * name. Returns how many changed.
 */
export function dropSectionProjects(
  items: readonly ServerItem[],
  overlay: Overlay,
  /** The projects that still exist, if known: their sections stay. */
  projects?: ReadonlySet<number>
): { overlay: Overlay; dropped: number } {
  const onServer = new Set(items.map((item) => item.client_id))
  const next = new Map(overlay)
  let dropped = 0
  for (const [clientId, edit] of overlay) {
    if (edit.projectId === undefined || onServer.has(clientId)) continue
    if (projects?.has(edit.projectId)) continue
    const rest = { ...edit, version: edit.version + 1 }
    delete rest.projectId
    next.set(clientId, rest)
    dropped += 1
  }
  return { overlay: dropped === 0 ? overlay : next, dropped }
}

/** The task cards to draw (#217): itemsOf without the sections. */
export function cardsOf(
  items: readonly ServerItem[],
  overlay: Overlay
): Card[] {
  return itemsOf(items, overlay).filter((i): i is Card => i.kind === "task")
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
 * The next batch: items to take off by id, items to add, fields to change.
 *
 * - A removed item the server has goes out as a delete.
 * - A removed item whose add went out but whose id is not known yet (the
 *   answer was lost) goes out as that add again, which the server answers
 *   with the item it has (client_id makes a repeat safe); the delete waits
 *   for the next batch, once the id is known.
 * - An added item the server does not have goes out as a create, then
 *   counts as sent, unless another card of its task waits for that delete.
 * - Changed fields of an item the server has go out as an update; its
 *   section as parent_client_id, which the server finds after the batch's
 *   creates.
 * - An entry for an item that is gone from the server (deleted with its
 *   task, or from another tab) and was not added here is dropped.
 */
export function buildBatch(
  items: readonly ServerItem[],
  overlay: Overlay
): Batch {
  const ids = new Map(items.map((item) => [item.client_id, item.id]))
  const create: ItemCreate[] = []
  const update: ItemUpdate[] = []
  const del: number[] = []
  const covers = new Map<string, number>()
  const next = new Map(overlay)

  const createOf = (clientId: string, edit: Edit) => {
    const f = edit.fields
    const base = {
      client_id: clientId,
      x: f.x ?? 0,
      y: f.y ?? 0,
      z: f.z ?? 0,
      ...(f.parent ? { parent_client_id: f.parent } : {}),
    }
    if (edit.taskId !== undefined) {
      create.push({
        ...base,
        kind: "task",
        task_id: edit.taskId,
        width: f.width ?? CARD_WIDTH,
        height: f.height ?? CARD_HEIGHT,
      })
    } else if (edit.element === "note") {
      create.push({
        ...base,
        kind: "note",
        width: f.width ?? NOTE_MIN_WIDTH,
        height: f.height ?? NOTE_MIN_HEIGHT,
        data: noteData(f.data),
      })
    } else if (edit.element === "text") {
      create.push({
        ...base,
        kind: "text",
        width: f.width ?? TEXT_MIN_WIDTH,
        height: f.height ?? TEXT_MIN_HEIGHT,
        data: textData(f.data),
      })
    } else if (edit.element === "shape") {
      create.push({
        ...base,
        kind: "shape",
        width: f.width ?? SHAPE_WIDTH,
        height: f.height ?? SHAPE_HEIGHT,
        data: shapeData(f.data),
      })
    } else if (edit.element === "drawing") {
      create.push({
        ...base,
        kind: "drawing",
        width: f.width ?? 1,
        height: f.height ?? 1,
        data: drawingData(f.data),
      })
    } else {
      create.push({
        ...base,
        kind: "section",
        width: f.width ?? SECTION_WIDTH,
        height: f.height ?? SECTION_HEIGHT,
        data: (f.data as SectionData | undefined) ?? sectionData(undefined),
        ...(edit.projectId !== undefined ? { project_id: edit.projectId } : {}),
      })
    }
    next.set(clientId, { ...edit, sent: true })
  }

  const updateOf = (id: number, fields: Fields): ItemUpdate => {
    const { parent, ...rest } = fields
    return {
      id,
      ...rest,
      ...(parent !== undefined ? { parent_client_id: parent } : {}),
    }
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
      } else if (isAdded(edit) && edit.sent) {
        createOf(clientId, edit)
      } else {
        next.delete(clientId)
      }
    } else if (id !== undefined) {
      if (Object.keys(edit.fields).length > 0) {
        update.push(updateOf(id, edit.fields))
      }
      covers.set(clientId, edit.version)
    } else if (isAdded(edit)) {
      if (edit.taskId !== undefined && leaving.has(edit.taskId)) continue
      createOf(clientId, edit)
      covers.set(clientId, edit.version)
    } else {
      next.delete(clientId)
    }
  }

  const empty = create.length === 0 && update.length === 0 && del.length === 0
  const items_: ItemChanges = {}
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
