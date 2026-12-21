/**
 * The canvas as a list (#226, spec 6.10): the Outline, and the order Tab
 * takes through the items. Both read the canvas the same way, left to
 * right and top to bottom, a section first and then what it holds.
 */
import type { Item } from "@/features/canvas/sync"

/**
 * How far below a row's first item another may start and still be in that
 * row: items laid side by side by hand are rarely at the same height, and
 * one 30 px higher on the right is still read after the one on the left.
 */
export const ROW_TOLERANCE = 40

/** Items in reading order: rows from the top, each row from the left. */
export function readingOrder<T extends { x: number; y: number }>(
  items: readonly T[]
): T[] {
  const rows: T[][] = []
  for (const item of items.toSorted((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.at(-1)
    if (row && item.y - row[0].y <= ROW_TOLERANCE) row.push(item)
    else rows.push([item])
  }
  return rows.flatMap((row) => row.toSorted((a, b) => a.x - b.x || a.y - b.y))
}

/** One line of the Outline: an item and, for a section, what it holds. */
export type OutlineEntry = { item: Item; children: OutlineEntry[] }

/**
 * The canvas by sections: the items that lie in no section in reading
 * order, each section followed by what it holds, in reading order too. An
 * item whose section is not on the canvas is read at the top level.
 */
export function outlineOf(items: readonly Item[]): OutlineEntry[] {
  const known = new Set(items.map((i) => i.clientId))
  const byParent = new Map<string | null, Item[]>()
  for (const item of items) {
    const parent =
      item.parent !== null && known.has(item.parent) ? item.parent : null
    const siblings = byParent.get(parent)
    if (siblings) siblings.push(item)
    else byParent.set(parent, [item])
  }
  // Each section is walked once, so a broken parent chain cannot loop.
  const walked = new Set<string | null>()
  const walk = (parent: string | null): OutlineEntry[] => {
    if (walked.has(parent)) return []
    walked.add(parent)
    return readingOrder(byParent.get(parent) ?? []).map((item) => ({
      item,
      children: item.kind === "section" ? walk(item.clientId) : [],
    }))
  }
  return walk(null)
}

/** The Outline's items one after another, without the hidden ones. */
export function flatOrder(
  outline: readonly OutlineEntry[],
  hidden: ReadonlySet<string>
): string[] {
  return outline.flatMap((entry) =>
    hidden.has(entry.item.clientId)
      ? []
      : [entry.item.clientId, ...flatOrder(entry.children, hidden)]
  )
}

/**
 * The entries that match, with the sections they lie in; a section that
 * matches keeps all it holds.
 */
export function filterOutline(
  outline: readonly OutlineEntry[],
  matches: (item: Item) => boolean
): OutlineEntry[] {
  return outline.flatMap((entry) => {
    if (matches(entry.item)) return [entry]
    const children = filterOutline(entry.children, matches)
    return children.length > 0 ? [{ ...entry, children }] : []
  })
}

/**
 * Where Tab (or Shift+Tab with `back`) goes from `current` in `order`:
 * an index, -1 before the first or order.length after the last. From
 * outside the order (null, or an id no longer in it) it starts at the
 * first going forward and leaves going back.
 */
export function stepIn(
  order: readonly string[],
  current: string | null,
  back: boolean
): number {
  const at = current === null ? -1 : order.indexOf(current)
  if (at === -1) return back ? -1 : 0
  return back ? at - 1 : at + 1
}
