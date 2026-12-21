import { describe, expect, it } from "vitest"

import {
  filterOutline,
  flatOrder,
  outlineOf,
  readingOrder,
  stepIn,
  type OutlineEntry,
} from "@/features/canvas/outline"
import type { Card, Item, Note, Section } from "@/features/canvas/sync"

const card = (
  id: string,
  x: number,
  y: number,
  parent: string | null = null
): Card => ({
  kind: "task",
  clientId: id,
  id: null,
  taskId: Number(id.replace(/\D/g, "")) || 1,
  parent,
  x,
  y,
  width: 240,
  height: 112,
  z: 0,
})

const section = (
  id: string,
  x: number,
  y: number,
  options: { parent?: string; collapsed?: boolean } = {}
): Section => ({
  kind: "section",
  clientId: id,
  id: null,
  parent: options.parent ?? null,
  x,
  y,
  width: 600,
  height: 400,
  z: 0,
  projectId: null,
  data: { name: id, collapsed: options.collapsed ?? false },
})

const note = (id: string, x: number, y: number, text = id): Note => ({
  kind: "note",
  clientId: id,
  id: null,
  parent: null,
  x,
  y,
  width: 200,
  height: 120,
  z: 0,
  data: { text, color: "yellow" },
})

const ids = (entries: readonly OutlineEntry[]): unknown[] =>
  entries.map((e) =>
    e.children.length > 0 ? [e.item.clientId, ids(e.children)] : e.item.clientId
  )

describe("readingOrder", () => {
  it("goes left to right, then top to bottom", () => {
    const items = [
      card("c", 0, 300),
      card("b", 400, 0),
      card("a", 0, 0),
      card("d", 400, 300),
    ]
    expect(readingOrder(items).map((i) => i.clientId)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ])
  })

  it("keeps items whose tops are close in one row, by their left edges", () => {
    // The right card sits 30 px higher: it is still to the right in the
    // same row, not before the left one.
    const items = [card("left", 0, 100), card("right", 400, 70)]
    expect(readingOrder(items).map((i) => i.clientId)).toEqual([
      "left",
      "right",
    ])
  })

  it("starts a new row once an item lies well below the row's first", () => {
    const items = [card("top", 400, 0), card("below", 0, 120)]
    expect(readingOrder(items).map((i) => i.clientId)).toEqual(["top", "below"])
  })
})

describe("outlineOf", () => {
  it("lists sections with what they hold, the rest at the top level", () => {
    const items: Item[] = [
      note("idea", 800, 0),
      card("t2", 360, 80, "s1"),
      section("s1", 0, 0),
      card("t1", 40, 80, "s1"),
      card("loose", 0, 600),
    ]
    expect(ids(outlineOf(items))).toEqual([
      ["s1", ["t1", "t2"]],
      "idea",
      "loose",
    ])
  })

  it("nests a section in a section", () => {
    const items: Item[] = [
      section("outer", 0, 0),
      section("inner", 40, 60, { parent: "outer" }),
      card("deep", 60, 120, "inner"),
      card("near", 500, 60, "outer"),
    ]
    expect(ids(outlineOf(items))).toEqual([
      ["outer", [["inner", ["deep"]], "near"]],
    ])
  })

  it("puts an item whose section is gone at the top level", () => {
    expect(ids(outlineOf([card("orphan", 0, 0, "missing")]))).toEqual([
      "orphan",
    ])
  })
})

describe("flatOrder", () => {
  it("walks a section, then what it holds, then the next item", () => {
    const outline = outlineOf([
      section("s1", 0, 0),
      card("t1", 40, 80, "s1"),
      card("loose", 700, 0),
    ])
    expect(flatOrder(outline, new Set())).toEqual(["s1", "t1", "loose"])
  })

  it("skips what a collapsed section hides", () => {
    const outline = outlineOf([
      section("s1", 0, 0, { collapsed: true }),
      card("t1", 40, 80, "s1"),
      card("loose", 700, 0),
    ])
    expect(flatOrder(outline, new Set(["t1"]))).toEqual(["s1", "loose"])
  })
})

describe("filterOutline", () => {
  it("keeps the matches and the sections they lie in", () => {
    const outline = outlineOf([
      section("s1", 0, 0),
      card("t1", 40, 80, "s1"),
      card("t2", 360, 80, "s1"),
      note("other", 700, 0),
    ])
    expect(
      ids(filterOutline(outline, (item) => item.clientId === "t2"))
    ).toEqual([["s1", ["t2"]]])
  })

  it("keeps all of a section that matches itself", () => {
    const outline = outlineOf([section("s1", 0, 0), card("t1", 40, 80, "s1")])
    expect(
      ids(filterOutline(outline, (item) => item.clientId === "s1"))
    ).toEqual([["s1", ["t1"]]])
  })
})

describe("stepIn", () => {
  const order = ["a", "b", "c"]
  it("goes to the next or the previous one", () => {
    expect(stepIn(order, "b", false)).toBe(2)
    expect(stepIn(order, "b", true)).toBe(0)
  })
  it("starts at the first from outside, forward", () => {
    expect(stepIn(order, null, false)).toBe(0)
  })
  it("says when it runs off either end", () => {
    expect(stepIn(order, "c", false)).toBe(3)
    expect(stepIn(order, "a", true)).toBe(-1)
    expect(stepIn(order, null, true)).toBe(-1)
  })
  it("starts again from outside for an id it does not know", () => {
    expect(stepIn(order, "gone", false)).toBe(0)
  })
})
