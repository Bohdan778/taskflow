/**
 * The canvas's Undo history (#225, spec 6.8): steps from what changed,
 * merged per action, capped at 100, forgotten items, and how a side of a
 * step is put back.
 */
import { describe, expect, it } from "vitest"

import type { Connector } from "@/features/canvas/connectors"
import {
  CanvasHistory,
  emptyHistory,
  forget,
  HISTORY_LIMIT,
  itemsAfter,
  mergeSteps,
  planOf,
  record,
  redo,
  stepOf,
  undo,
  type Drawn,
  type Step,
} from "@/features/canvas/history"
import type { Item } from "@/features/canvas/sync"

function note(clientId: string, x: number, text = "Hi"): Item {
  return {
    kind: "note",
    clientId,
    id: 1,
    parent: null,
    x,
    y: 0,
    width: 200,
    height: 100,
    z: 1,
    data: { text, color: "yellow" },
  }
}

function line(clientId: string, label = ""): Connector {
  return {
    clientId,
    id: 5,
    source: "a",
    target: "b",
    data: {
      arrows: "end",
      line: "solid",
      color: "default",
      label,
      source_side: null,
      target_side: null,
    },
  }
}

const drawn = (items: Item[], lines: Connector[] = []): Drawn => ({
  items: new Map(items.map((i) => [i.clientId, i])),
  lines: new Map(lines.map((l) => [l.clientId, l])),
})

const stepMoving = (id: string, from: number, to: number): Step =>
  stepOf(
    { items: [id], lines: [] },
    drawn([note(id, from)]),
    drawn([note(id, to)])
  )!

describe("stepOf", () => {
  it("keeps each touched item as it was before and after", () => {
    const step = stepMoving("a", 0, 50)
    expect(step.items.get("a")).toMatchObject({
      before: { x: 0 },
      after: { x: 50 },
    })
  })

  it("leaves out what looks the same, and is null when nothing changed", () => {
    expect(
      stepOf(
        { items: ["a"], lines: [] },
        drawn([note("a", 0)]),
        drawn([{ ...note("a", 0), id: 9 }])
      )
    ).toBeNull()
  })

  it("an added item was null before, a removed one is null after", () => {
    const added = stepOf(
      { items: ["a"], lines: ["l"] },
      drawn([]),
      drawn([note("a", 0)], [line("l")])
    )!
    expect(added.items.get("a")?.before).toBeNull()
    expect(added.lines.get("l")?.before).toBeNull()
    const removed = stepOf(
      { items: ["a"], lines: [] },
      drawn([note("a", 0)]),
      drawn([])
    )!
    expect(removed.items.get("a")?.after).toBeNull()
  })
})

describe("mergeSteps", () => {
  it("keeps the first before and the last after", () => {
    const merged = mergeSteps(stepMoving("a", 0, 50), stepMoving("a", 50, 80))!
    expect(merged.items.get("a")).toMatchObject({
      before: { x: 0 },
      after: { x: 80 },
    })
  })

  it("drops what ends as it began, and is null when all does", () => {
    expect(
      mergeSteps(stepMoving("a", 0, 50), stepMoving("a", 50, 0))
    ).toBeNull()
  })
})

describe("record, undo and redo", () => {
  it("undo takes the last step back and redo does it again", () => {
    let history = record(emptyHistory, stepMoving("a", 0, 10))
    history = record(history, stepMoving("a", 10, 20))
    const back = undo(history)!
    expect(back.step.items.get("a")?.after).toMatchObject({ x: 20 })
    const again = redo(back.history)!
    expect(again.step).toBe(back.step)
    expect(again.history.past).toHaveLength(2)
    expect(again.history.future).toHaveLength(0)
  })

  it("a new step drops what Redo had", () => {
    const history = record(emptyHistory, stepMoving("a", 0, 10))
    const back = undo(history)!
    expect(record(back.history, stepMoving("b", 0, 5)).future).toEqual([])
  })

  it(`keeps the last ${HISTORY_LIMIT} steps`, () => {
    let history = emptyHistory
    for (let n = 0; n < HISTORY_LIMIT + 5; n++) {
      history = record(history, stepMoving(`i${n}`, 0, 1))
    }
    expect(history.past).toHaveLength(HISTORY_LIMIT)
    expect(history.past[0].items.has("i5")).toBe(true)
  })

  it("nothing to undo or redo is null", () => {
    expect(undo(emptyHistory)).toBeNull()
    expect(redo(emptyHistory)).toBeNull()
  })
})

describe("forget", () => {
  it("drops the items from every step, and the steps left empty", () => {
    let history = record(emptyHistory, stepMoving("a", 0, 10))
    history = record(
      history,
      mergeSteps(stepMoving("a", 10, 20), stepMoving("b", 0, 5))!
    )
    const left = forget(history, { items: ["a"] })
    expect(left.past).toHaveLength(1)
    expect([...left.past[0].items.keys()]).toEqual(["b"])
  })
})

describe("planOf", () => {
  const step: Step = {
    items: new Map([
      ["moved", { before: note("moved", 0), after: note("moved", 9) }],
      ["gone", { before: note("gone", 0), after: null }],
      ["made", { before: null, after: note("made", 0) }],
    ]),
    lines: new Map([
      ["l1", { before: line("l1"), after: null }],
      ["l2", { before: line("l2"), after: line("l2", "new") }],
    ]),
  }

  it("Undo changes what is there, brings back what went, takes off what came", () => {
    const now = drawn([note("moved", 9), note("made", 0)], [line("l2", "new")])
    const plan = planOf(step, "before", now)
    expect(plan.change.map((i) => [i.clientId, i.x])).toEqual([["moved", 0]])
    expect(plan.restore.map((i) => i.clientId)).toEqual(["gone"])
    expect(plan.remove).toEqual(["made"])
    expect(plan.restoreLines.map((l) => l.clientId)).toEqual(["l1"])
    expect(plan.changeLines.map((l) => l.data.label)).toEqual([""])
  })

  it("Redo does the other side; what is gone already stays gone", () => {
    const plan = planOf(step, "after", drawn([note("moved", 0)]))
    expect(plan.change.map((i) => i.x)).toEqual([9])
    expect(plan.remove).toEqual([])
    expect(plan.restore.map((i) => i.clientId)).toEqual(["made"])
    expect(plan.removeLines).toEqual([])
    expect(itemsAfter(step, "after")).toEqual(["moved", "made"])
  })
})

describe("CanvasHistory", () => {
  /** A history over a plain map of items, as the editor's over the saver. */
  function setup() {
    type Changes = { items: Map<string, Item>; lines: Map<string, Connector> }
    const history = new CanvasHistory<Changes>(
      (c) => ({ items: c.items, lines: c.lines }),
      (c) => [c.items, c.lines]
    )
    let now: Changes = { items: new Map(), lines: new Map() }
    const edit = (fn: (items: Map<string, Item>) => void) => {
      const before = now
      const items = new Map(now.items)
      fn(items)
      now = { items, lines: now.lines }
      history.edited(before, now)
    }
    return { history, edit, get: () => now }
  }

  it("makes one step of the edits of one task of the browser", async () => {
    const { history, edit } = setup()
    edit((m) => m.set("a", note("a", 0)))
    edit((m) => m.set("b", note("b", 0)))
    await Promise.resolve()
    let undone: Step | null = null
    history.undo((step) => {
      undone = step
    })
    expect([...undone!.items.keys()]).toEqual(["a", "b"])
    expect(history.getSnapshot()).toEqual({ canUndo: false, canRedo: true })
  })

  it("records nothing of an untracked change, nor of what Undo does", async () => {
    const { history, edit } = setup()
    history.untracked(() => edit((m) => m.set("a", note("a", 0))))
    await Promise.resolve()
    expect(history.getSnapshot().canUndo).toBe(false)
    edit((m) => m.set("b", note("b", 0)))
    history.undo(() => edit((m) => m.delete("b")))
    expect(history.getSnapshot()).toEqual({ canUndo: false, canRedo: true })
  })

  it("an amend joins the last step when it touches the same items", async () => {
    const { history, edit } = setup()
    edit((m) => m.set("a", note("a", 0, "Hi")))
    await Promise.resolve()
    history.amend(() =>
      edit((m) => m.set("a", { ...note("a", 0), width: 300 }))
    )
    let undone: Step | null = null
    history.undo((step) => {
      undone = step
    })
    expect(undone!.items.get("a")?.after).toMatchObject({ width: 300 })
    expect(history.getSnapshot().canUndo).toBe(false)
  })

  it("an amend of other items is left out", async () => {
    const { history, edit } = setup()
    edit((m) => m.set("a", note("a", 0)))
    await Promise.resolve()
    history.amend(() => edit((m) => m.set("b", note("b", 0))))
    let undone: Step | null = null
    history.undo((step) => {
      undone = step
    })
    expect([...undone!.items.keys()]).toEqual(["a"])
  })

  it("untracked with gone forgets those items", async () => {
    const { history, edit } = setup()
    edit((m) => m.set("a", note("a", 0)))
    await Promise.resolve()
    history.untracked(() => edit((m) => m.delete("a")), { items: ["a"] })
    expect(history.getSnapshot().canUndo).toBe(false)
  })
})
