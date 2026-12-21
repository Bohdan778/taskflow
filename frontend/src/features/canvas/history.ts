/**
 * Undo and Redo on the canvas (#225, spec 6.8) as pure functions.
 *
 * A step is what one action did to the canvas: for each item and each line
 * it touched, how it was before and after (null: not on the canvas). The
 * editor makes a step from the drawn items and lines before and after the
 * saver's change (and merges the changes of one action into one step), so
 * every kind of item and every way of changing it is covered without each
 * action knowing about the history.
 *
 * Undo puts the step's items and lines back as they were before, Redo as
 * they were after, whole: an item that is still there gets its fields, one
 * that is gone comes back (restoreItems), one that was not there goes.
 * Only the canvas: a task's data is never in a step (a card is its place,
 * not its task), so Ctrl+Z never changes a task (spec 6.8).
 */
import type { Connector } from "@/features/canvas/connectors"
import type { Item } from "@/features/canvas/sync"

/** How many steps Undo keeps (spec 6.8). */
export const HISTORY_LIMIT = 100

export type Change<T> = { before: T | null; after: T | null }

export type Step = {
  items: ReadonlyMap<string, Change<Item>>
  lines: ReadonlyMap<string, Change<Connector>>
}

export type History = {
  /** The steps Undo takes back, the last one last. */
  past: readonly Step[]
  /** The steps Redo does again, the next one last. */
  future: readonly Step[]
}

export const emptyHistory: History = { past: [], future: [] }

/** Whether two snapshots of an item or a line are the same. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Item and line snapshots with the fields that matter for Undo: the id the
 * server gave is left out, as it says nothing about how the item looks.
 */
function snapshot<T extends { id: number | null }>(value: T | undefined) {
  if (value === undefined) return null
  return { ...value, id: null }
}

/**
 * The step of one change: the touched items and lines as they were drawn
 * before and after it. Those that look the same are left out; null when
 * nothing changed.
 */
export function stepOf(
  touched: { items: Iterable<string>; lines: Iterable<string> },
  before: {
    items: ReadonlyMap<string, Item>
    lines: ReadonlyMap<string, Connector>
  },
  after: {
    items: ReadonlyMap<string, Item>
    lines: ReadonlyMap<string, Connector>
  }
): Step | null {
  const items = new Map<string, Change<Item>>()
  for (const id of touched.items) {
    const change = {
      before: snapshot(before.items.get(id)),
      after: snapshot(after.items.get(id)),
    }
    if (!same(change.before, change.after)) items.set(id, change)
  }
  const lines = new Map<string, Change<Connector>>()
  for (const id of touched.lines) {
    const change = {
      before: snapshot(before.lines.get(id)),
      after: snapshot(after.lines.get(id)),
    }
    if (!same(change.before, change.after)) lines.set(id, change)
  }
  return items.size === 0 && lines.size === 0 ? null : { items, lines }
}

/**
 * Two changes of one action as one step: each entry as it was before the
 * first and after the second. Entries that end as they began go.
 */
export function mergeSteps(first: Step, second: Step): Step | null {
  const merge = <T>(
    a: ReadonlyMap<string, Change<T>>,
    b: ReadonlyMap<string, Change<T>>
  ) => {
    const out = new Map(a)
    for (const [id, change] of b) {
      const earlier = a.get(id)
      const merged = earlier
        ? { before: earlier.before, after: change.after }
        : change
      if (same(merged.before, merged.after)) out.delete(id)
      else out.set(id, merged)
    }
    return out
  }
  const items = merge(first.items, second.items)
  const lines = merge(first.lines, second.lines)
  return items.size === 0 && lines.size === 0 ? null : { items, lines }
}

/** A new step: Undo takes it back first; what Redo had is gone. */
export function record(
  history: History,
  step: Step,
  limit = HISTORY_LIMIT
): History {
  return { past: [...history.past, step].slice(-limit), future: [] }
}

/** The step Undo takes back, and the history after it. */
export function undo(
  history: History
): { step: Step; history: History } | null {
  const step = history.past.at(-1)
  if (!step) return null
  return {
    step,
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, step],
    },
  }
}

/** The step Redo does again, and the history after it. */
export function redo(
  history: History
): { step: Step; history: History } | null {
  const step = history.future.at(-1)
  if (!step) return null
  return {
    step,
    history: {
      past: [...history.past, step],
      future: history.future.slice(0, -1),
    },
  }
}

/**
 * Drops items and lines from every step: something outside the history
 * (Undo of a Quick Create, a note turned into a task) took them off or
 * made them, so Undo must not bring them back. Steps left empty go.
 */
export function forget(
  history: History,
  ids: { items?: Iterable<string>; lines?: Iterable<string> }
): History {
  const items = new Set(ids.items ?? [])
  const lines = new Set(ids.lines ?? [])
  if (items.size === 0 && lines.size === 0) return history
  const strip = (steps: readonly Step[]) =>
    steps.flatMap((step) => {
      const kept = {
        items: new Map([...step.items].filter(([id]) => !items.has(id))),
        lines: new Map([...step.lines].filter(([id]) => !lines.has(id))),
      }
      return kept.items.size === 0 && kept.lines.size === 0 ? [] : [kept]
    })
  return { past: strip(history.past), future: strip(history.future) }
}

/** What applying one side of a step does, item by item and line by line. */
export type Plan = {
  /** Items there now that get these fields. */
  change: Item[]
  /** Items not there now that come back as they were. */
  restore: Item[]
  /** Items that go. */
  remove: string[]
  changeLines: Connector[]
  restoreLines: Connector[]
  removeLines: string[]
}

/**
 * How to make the canvas look as one side of a step says (`before` for
 * Undo, `after` for Redo), given the items and lines drawn now.
 */
export function planOf(
  step: Step,
  side: "before" | "after",
  now: {
    items: ReadonlyMap<string, Item>
    lines: ReadonlyMap<string, Connector>
  }
): Plan {
  const plan: Plan = {
    change: [],
    restore: [],
    remove: [],
    changeLines: [],
    restoreLines: [],
    removeLines: [],
  }
  for (const [id, change] of step.items) {
    const want = change[side]
    if (want === null) {
      if (now.items.has(id)) plan.remove.push(id)
    } else if (now.items.has(id)) {
      plan.change.push(want)
    } else {
      plan.restore.push(want)
    }
  }
  for (const [id, change] of step.lines) {
    const want = change[side]
    if (want === null) {
      if (now.lines.has(id)) plan.removeLines.push(id)
    } else if (now.lines.has(id)) {
      plan.changeLines.push(want)
    } else {
      plan.restoreLines.push(want)
    }
  }
  return plan
}

/** The client_ids of the items a side of a step leaves on the canvas. */
export function itemsAfter(step: Step, side: "before" | "after"): string[] {
  return [...step.items].flatMap(([id, change]) =>
    change[side] !== null ? [id] : []
  )
}

/** What the history reads: the items and lines drawn with some changes. */
export type Drawn = {
  items: ReadonlyMap<string, Item>
  lines: ReadonlyMap<string, Connector>
}

/** The client_ids whose entry differs between two overlays. */
function touchedKeys<V>(
  before: ReadonlyMap<string, V>,
  after: ReadonlyMap<string, V>
): string[] {
  const keys = new Set<string>()
  for (const [id, edit] of after) if (before.get(id) !== edit) keys.add(id)
  for (const id of before.keys()) if (!after.has(id)) keys.add(id)
  return [...keys]
}

export type HistoryState = { canUndo: boolean; canRedo: boolean }

/**
 * The canvas's history while the editor is open (it lives outside React,
 * like the saver). `edited` takes the saver's edits: the changes of one
 * action (one task of the browser) become one step. `untracked` runs a
 * change that is not the user's canvas action (a task's data, a size that
 * follows the text); `forget` drops items it took off or made from every
 * step.
 */
export class CanvasHistory<O> {
  private history: History = emptyHistory
  /**
   * The action under way: the canvas as drawn before its first edit and
   * after its last one, and what its edits touched. Read at each edit, so
   * a save that lands between two edits does not change what was before.
   */
  private action: {
    before: Drawn
    after: Drawn
    items: Set<string>
    lines: Set<string>
  } | null = null
  private quiet = 0
  private amending = 0
  private state: HistoryState = { canUndo: false, canRedo: false }
  private readonly listeners = new Set<() => void>()
  /** The items and lines drawn with these unsaved changes. */
  private readonly read: (changes: O) => Drawn
  /** The two overlays of the changes (items, lines). */
  private readonly overlays: (
    changes: O
  ) => [ReadonlyMap<string, unknown>, ReadonlyMap<string, unknown>]
  private readonly limit: number

  constructor(
    read: (changes: O) => Drawn,
    overlays: (
      changes: O
    ) => [ReadonlyMap<string, unknown>, ReadonlyMap<string, unknown>],
    limit = HISTORY_LIMIT
  ) {
    this.read = read
    this.overlays = overlays
    this.limit = limit
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): HistoryState => this.state

  private changed() {
    const state = {
      canUndo: this.history.past.length > 0 || this.action !== null,
      canRedo: this.history.future.length > 0,
    }
    if (
      state.canUndo !== this.state.canUndo ||
      state.canRedo !== this.state.canRedo
    ) {
      this.state = state
      this.listeners.forEach((listener) => listener())
    }
  }

  /** An edit of the saver's: part of the step of the action under way. */
  edited = (before: O, after: O) => {
    if (this.quiet > 0) return
    const [itemsBefore, linesBefore] = this.overlays(before)
    const [itemsAfter, linesAfter] = this.overlays(after)
    const items = touchedKeys(itemsBefore, itemsAfter)
    const lines = touchedKeys(linesBefore, linesAfter)
    if (this.amending > 0 && this.action === null) {
      this.amendLast(
        stepOf({ items, lines }, this.read(before), this.read(after))
      )
      return
    }
    if (this.action) {
      this.action.after = this.read(after)
      for (const id of items) this.action.items.add(id)
      for (const id of lines) this.action.lines.add(id)
    } else {
      this.action = {
        before: this.read(before),
        after: this.read(after),
        items: new Set(items),
        lines: new Set(lines),
      }
      queueMicrotask(() => this.commit())
    }
    this.changed()
  }

  /**
   * A size that follows the text belongs to the step that changed the
   * text: merged into the last step if that touched the same items, and
   * left out of the history otherwise.
   */
  private amendLast(step: Step | null) {
    if (!step) return
    const last = this.history.past.at(-1)
    const ids = [...step.items.keys(), ...step.lines.keys()]
    if (!last || !ids.every((id) => last.items.has(id) || last.lines.has(id)))
      return
    const merged = mergeSteps(last, step)
    this.history = {
      past: [...this.history.past.slice(0, -1), ...(merged ? [merged] : [])],
      future: this.history.future,
    }
    this.changed()
  }

  /** Ends the action under way: its step goes on the history. */
  commit() {
    if (this.action) {
      const { before, after, items, lines } = this.action
      this.action = null
      const step = stepOf({ items, lines }, before, after)
      if (step) this.history = record(this.history, step, this.limit)
    }
    this.changed()
  }

  /**
   * Runs a change that follows the last action by itself (a note's size
   * that follows its new text): it joins that action's step instead of
   * being one of its own.
   */
  amend(fn: () => void) {
    this.amending += 1
    try {
      fn()
    } finally {
      this.amending -= 1
    }
  }

  /** Runs a change that Undo does not take back. */
  untracked(
    fn: () => void,
    gone?: { items?: Iterable<string>; lines?: Iterable<string> }
  ) {
    this.quiet += 1
    try {
      fn()
    } finally {
      this.quiet -= 1
    }
    if (gone) {
      this.commit()
      this.history = forget(this.history, gone)
      this.changed()
    }
  }

  /**
   * Undo: `apply` makes the canvas look as the last step's `before` says;
   * what it changes is not a new step. Returns the step, null if none.
   */
  undo(apply: (step: Step, side: "before") => void): Step | null {
    this.commit()
    const done = undo(this.history)
    if (!done) return null
    this.history = done.history
    this.untracked(() => apply(done.step, "before"))
    this.changed()
    return done.step
  }

  /** Redo: the next step's `after`, as undo does. */
  redo(apply: (step: Step, side: "after") => void): Step | null {
    this.commit()
    const done = redo(this.history)
    if (!done) return null
    this.history = done.history
    this.untracked(() => apply(done.step, "after"))
    this.changed()
    return done.step
  }
}
