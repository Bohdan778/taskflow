/**
 * Sections on the canvas (#218, spec 6.3) as pure functions: what lies in
 * what, where a dropped item lands, what a drawn frame takes in and where
 * "Move to section…" puts an item.
 *
 * The nesting rule, as the API checks it: a section may lie in a section
 * that lies in none, and a section that holds sections lies in none, so
 * nothing is ever three deep. Any other item may lie in any section.
 *
 * Every item keeps canvas coordinates whatever its section, so moving a
 * section moves the items in it by the same amount (`withContents`).
 */
import type { Item, Section } from "@/features/canvas/sync"

export type Rect = { x: number; y: number; width: number; height: number }

/** The height of a section's header, and of a collapsed section. */
export const SECTION_HEADER = 44
/** Room kept between a section's edge and what "Move to section…" puts in. */
const PAD = 24
const GAP = 24

function isSection(item: Item | undefined): item is Section {
  return item?.kind === "section"
}

/** The items lying straight in each section, by the section's client_id. */
function childrenBySection(items: readonly Item[]): Map<string, Item[]> {
  const children = new Map<string, Item[]>()
  for (const item of items) {
    if (item.parent === null) continue
    const list = children.get(item.parent) ?? []
    list.push(item)
    children.set(item.parent, list)
  }
  return children
}

/**
 * Every item in the section, also those in a section of it (client_ids).
 * Guarded against a cycle the server would never save.
 */
export function descendants(
  items: readonly Item[],
  sectionId: string
): string[] {
  const children = childrenBySection(items)
  const found: string[] = []
  const seen = new Set([sectionId])
  const stack = [sectionId]
  while (stack.length > 0) {
    for (const child of children.get(stack.pop()!) ?? []) {
      if (seen.has(child.clientId)) continue
      seen.add(child.clientId)
      found.push(child.clientId)
      stack.push(child.clientId)
    }
  }
  return found
}

/** How many items a collapsed section says it holds ("N items"). */
export function countContents(items: readonly Item[], sectionId: string) {
  return descendants(items, sectionId).length
}

/** Whether a section holds another section. */
function holdsSections(items: readonly Item[], sectionId: string): boolean {
  return items.some((i) => i.parent === sectionId && i.kind === "section")
}

/** Items hidden in a collapsed section (or in a section inside one). */
export function hiddenItems(items: readonly Item[]): Set<string> {
  const hidden = new Set<string>()
  for (const item of items) {
    if (isSection(item) && item.data.collapsed) {
      for (const id of descendants(items, item.clientId)) hidden.add(id)
    }
  }
  return hidden
}

/** The rectangle a section takes on screen: only its header if collapsed. */
export function shownRect(item: Item): Rect {
  return {
    x: item.x,
    y: item.y,
    width: item.width,
    height:
      isSection(item) && item.data.collapsed ? SECTION_HEADER : item.height,
  }
}

/**
 * Whether `section` may hold `item` by spec 6.3: not the item itself or a
 * section inside it, not collapsed, and not three deep. A closed section
 * (an archived project's, spec 6.5) takes no task card.
 */
export function canHold(
  items: readonly Item[],
  section: Item,
  item: Item
): boolean {
  if (!isSection(section) || section.data.collapsed) return false
  if (section.closed && item.kind === "task") return false
  if (section.clientId === item.clientId) return false
  if (descendants(items, item.clientId).includes(section.clientId)) {
    return false
  }
  if (item.kind === "section") {
    return section.parent === null && !holdsSections(items, item.clientId)
  }
  return true
}

function contains(outer: Rect, point: { x: number; y: number }) {
  return (
    point.x >= outer.x &&
    point.x <= outer.x + outer.width &&
    point.y >= outer.y &&
    point.y <= outer.y + outer.height
  )
}

function inside(outer: Rect, inner: Rect) {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  )
}

const area = (r: Rect) => r.width * r.height

/**
 * The section an item dropped with its middle at `rect`'s middle lands in:
 * the smallest one under that point that may hold it, or none (null). So
 * a card dropped in a section in a section goes to the inner one, and one
 * dragged out of every section lies in none.
 */
export function dropTarget(
  items: readonly Item[],
  item: Item,
  rect: Rect,
  hidden: ReadonlySet<string> = hiddenItems(items)
): string | null {
  const middle = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  let best: Section | null = null
  for (const candidate of items) {
    if (!isSection(candidate) || hidden.has(candidate.clientId)) continue
    if (!contains(shownRect(candidate), middle)) continue
    if (!canHold(items, candidate, item)) continue
    if (!best || area(candidate) < area(best)) best = candidate
  }
  return best?.clientId ?? null
}

/** The items among these whose section is not among them: those that move on their own. */
export function topmost(
  items: readonly Item[],
  byId: ReadonlyMap<string, Item>
): Item[] {
  const ids = new Set(items.map((i) => i.clientId))
  return items.filter((item) => {
    const seen = new Set<string>()
    for (let p = item.parent; p !== null && !seen.has(p);) {
      if (ids.has(p)) return false
      seen.add(p)
      p = byId.get(p)?.parent ?? null
    }
    return true
  })
}

type Point = { x: number; y: number }

/**
 * The new places of dragged items, with what each dragged section holds
 * moved by as much: canvas coordinates are absolute. An item that is
 * dragged itself (selected with its section) keeps its own place, so it
 * moves once.
 */
export function withContents(
  items: readonly Item[],
  positions: ReadonlyMap<string, Point>
): Map<string, Point> {
  const byId = new Map(items.map((i) => [i.clientId, i]))
  const places = new Map(positions)
  for (const [id, at] of positions) {
    const item = byId.get(id)
    if (!isSection(item)) continue
    const dx = at.x - item.x
    const dy = at.y - item.y
    for (const inside of descendants(items, id)) {
      const it = byId.get(inside)
      if (!it || positions.has(inside)) continue
      places.set(inside, { x: it.x + dx, y: it.y + dy })
    }
  }
  return places
}

/**
 * Where each dragged item that moves on its own lands (its section, or
 * null for none), with `places` from withContents. Each landing is judged
 * on the canvas with the landings before it made, so two sections dropped
 * together never end three deep. `first`: only the first such item, for
 * the highlight while dragging.
 */
export function landings(
  items: readonly Item[],
  places: ReadonlyMap<string, Point>,
  { first = false }: { first?: boolean } = {}
): { clientId: string; section: string | null }[] {
  let work = items.map((i) => {
    const at = places.get(i.clientId)
    return at ? { ...i, ...at } : i
  })
  const byId = new Map(work.map((i) => [i.clientId, i]))
  const roots = topmost(
    [...places.keys()].flatMap((id) => byId.get(id) ?? []),
    byId
  )
  const hidden = hiddenItems(work)
  const landed: { clientId: string; section: string | null }[] = []
  for (const root of first ? roots.slice(0, 1) : roots) {
    const moved = work.find((i) => i.clientId === root.clientId)!
    const section = dropTarget(work, moved, shownRect(moved), hidden)
    landed.push({ clientId: root.clientId, section })
    if (section !== moved.parent) {
      work = work.map((i) =>
        i.clientId === root.clientId ? { ...i, parent: section } : i
      )
    }
  }
  return landed
}

/** The sections "Move to section…" offers for these items, by name. */
export function sectionTargets(
  items: readonly Item[],
  moving: readonly Item[]
): Section[] {
  return items
    .filter(
      (s): s is Section =>
        isSection(s) &&
        moving.length > 0 &&
        moving.every((m) => canHold(items, s, m))
    )
    .sort((a, b) => a.data.name.localeCompare(b.data.name))
}

/**
 * Where a frame drawn with the Section tool lies, and what it takes in.
 *
 * `parent` is the smallest section the frame lies wholly in (null: none).
 * If that section lies in a section itself, the frame would be three deep:
 * `allowed` is false. The frame takes in the items lying wholly in it that
 * lie where it does (in `parent`, or in none); sections only where the new
 * one stays within the rule (it lies in none, and they hold no sections).
 * The items in a section taken in come with it.
 */
export function frameFor(
  items: readonly Item[],
  frame: Rect
): { parent: string | null; allowed: boolean; takes: string[] } {
  const hidden = hiddenItems(items)
  let parent: Section | null = null
  for (const s of items) {
    if (!isSection(s) || hidden.has(s.clientId) || s.data.collapsed) continue
    if (!inside(s, frame)) continue
    if (!parent || area(s) < area(parent)) parent = s
  }
  if (parent && parent.parent !== null) {
    return { parent: parent.clientId, allowed: false, takes: [] }
  }
  const parentId = parent?.clientId ?? null
  const takes = items
    .filter((i) => i.parent === parentId && !hidden.has(i.clientId))
    .filter((i) => inside(frame, shownRect(i)))
    .filter(
      (i) =>
        i.kind !== "section" ||
        (parentId === null && !holdsSections(items, i.clientId))
    )
    .map((i) => i.clientId)
  return { parent: parentId, allowed: true, takes }
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width + GAP &&
    b.x < a.x + a.width + GAP &&
    a.y < b.y + b.height + GAP &&
    b.y < a.y + a.height + GAP
  )
}

/**
 * Where "Move to section…" puts an item of `size` in `section`: the first
 * free place in rows from the top left of its inside, below the header.
 * When none is free, the item goes below the rest and the section grows
 * to hold it (`grow` is its new size, or null if it fits).
 */
export function placeIn(
  items: readonly Item[],
  section: Section,
  size: { width: number; height: number },
  moving: ReadonlySet<string> = new Set()
): { x: number; y: number; grow: { width: number; height: number } | null } {
  const taken = items
    .filter((i) => i.parent === section.clientId && !moving.has(i.clientId))
    .map(shownRect)
  const left = section.x + PAD
  const top = section.y + SECTION_HEADER + PAD
  const right = section.x + section.width - PAD
  const width = Math.max(section.width, size.width + 2 * PAD)
  const stepX = size.width + GAP
  const stepY = size.height + GAP
  const columns = Math.max(1, Math.floor((right - left + GAP) / stepX))
  let row = 0
  for (;;) {
    for (let column = 0; column < columns; column++) {
      const spot = { x: left + column * stepX, y: top + row * stepY }
      if (!taken.some((t) => overlaps(t, { ...spot, ...size }))) {
        const bottom = spot.y + size.height + PAD - section.y
        const height = Math.max(section.height, bottom)
        const grow =
          width === section.width && height === section.height
            ? null
            : { width, height }
        return { ...spot, grow }
      }
    }
    row += 1
  }
}
