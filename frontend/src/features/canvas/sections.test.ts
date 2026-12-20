import { describe, expect, it } from "vitest"

import {
  canHold,
  countContents,
  descendants,
  dropTarget,
  frameFor,
  hiddenItems,
  placeIn,
  SECTION_HEADER,
  sectionTargets,
  shownRect,
  landings,
  topmost,
  withContents,
} from "@/features/canvas/sections"
import type { Card, Item, Section } from "@/features/canvas/sync"

function section(
  clientId: string,
  rect: Partial<Section> = {},
  data: Partial<Section["data"]> = {}
): Section {
  return {
    kind: "section",
    clientId,
    id: null,
    parent: null,
    x: 0,
    y: 0,
    width: 1000,
    height: 600,
    z: 0,
    projectId: null,
    ...rect,
    data: { name: clientId, collapsed: false, ...data },
  }
}

function card(clientId: string, rect: Partial<Card> = {}): Card {
  return {
    kind: "task",
    clientId,
    id: null,
    taskId: 1,
    parent: null,
    x: 0,
    y: 0,
    width: 240,
    height: 112,
    z: 1,
    ...rect,
  }
}

// outer (0,0 1000x600) holds inner (100,100 400x300), which holds a;
// b lies in outer, c in none; lone (2000,0) is empty.
const outer = section("outer")
const inner = section("inner", {
  parent: "outer",
  x: 100,
  y: 100,
  width: 400,
  height: 300,
})
const lone = section("lone", { x: 2000 })
const a = card("a", { parent: "inner", x: 150, y: 160 })
const b = card("b", { parent: "outer", x: 600, y: 100 })
const c = card("c", { x: 3000, y: 900 })
const items: Item[] = [outer, inner, lone, a, b, c]

describe("descendants and countContents", () => {
  it("finds the items in a section, also in a section of it", () => {
    expect(descendants(items, "outer").sort()).toEqual(["a", "b", "inner"])
    expect(descendants(items, "inner")).toEqual(["a"])
    expect(countContents(items, "lone")).toBe(0)
    expect(countContents(items, "outer")).toBe(3)
  })

  it("does not loop on a cycle", () => {
    const x = section("x", { parent: "y" })
    const y = section("y", { parent: "x" })
    expect(descendants([x, y], "x")).toEqual(["y"])
  })
})

describe("collapsed sections", () => {
  it("hide what they hold and show only their header", () => {
    const shut = section("outer", {}, { collapsed: true })
    const list = [shut, inner, a, b, c]
    expect([...hiddenItems(list)].sort()).toEqual(["a", "b", "inner"])
    expect(shownRect(shut).height).toBe(SECTION_HEADER)
    expect(shownRect(outer).height).toBe(600)
  })
})

describe("canHold", () => {
  it("lets any section hold a card, open sections only", () => {
    expect(canHold(items, inner, c)).toBe(true)
    expect(canHold(items, outer, c)).toBe(true)
    expect(canHold(items, c, a)).toBe(false)
    const shut = section("lone", { x: 2000 }, { collapsed: true })
    expect(canHold([...items, shut], shut, c)).toBe(false)
  })

  it("keeps sections two deep at most", () => {
    // A section in a section that lies in none: fine.
    expect(canHold(items, lone, inner)).toBe(true)
    // In a section that lies in a section: three deep.
    expect(canHold(items, inner, lone)).toBe(false)
    // A section that holds sections lies in none.
    expect(canHold(items, lone, outer)).toBe(false)
  })

  it("never puts a section in itself or in a section of its own", () => {
    expect(canHold(items, outer, outer)).toBe(false)
    expect(canHold(items, inner, outer)).toBe(false)
  })
})

describe("dropTarget", () => {
  it("is the smallest section under the item's middle that may hold it", () => {
    const at = (x: number, y: number) => ({ x, y, width: 240, height: 112 })
    expect(dropTarget(items, c, at(150, 160))).toBe("inner")
    expect(dropTarget(items, c, at(600, 400))).toBe("outer")
    expect(dropTarget(items, a, at(3000, 900))).toBeNull()
  })

  it("skips a section that may not hold the item", () => {
    // lone dropped into inner would be three deep: outer takes it.
    expect(
      dropTarget(items, lone, { x: 150, y: 150, width: 200, height: 100 })
    ).toBe("outer")
  })

  it("skips hidden and collapsed sections", () => {
    const shut = section("outer", {}, { collapsed: true })
    const list = [shut, inner, a, b, c]
    expect(dropTarget(list, c, { x: 100, y: 0, width: 40, height: 40 })).toBe(
      null
    )
    expect(
      dropTarget(list, c, { x: 150, y: 160, width: 40, height: 40 })
    ).toBeNull()
  })
})

describe("sectionTargets", () => {
  it("lists the sections that may hold every item, by name", () => {
    expect(sectionTargets(items, [c]).map((s) => s.clientId)).toEqual([
      "inner",
      "lone",
      "outer",
    ])
    expect(sectionTargets(items, [lone]).map((s) => s.clientId)).toEqual([
      "outer",
    ])
    expect(sectionTargets(items, [outer, c])).toEqual([])
    expect(sectionTargets(items, [])).toEqual([])
  })
})

describe("frameFor", () => {
  it("takes in what lies wholly in the frame, where the frame lies", () => {
    expect(
      frameFor(items, { x: 2900, y: 800, width: 500, height: 400 })
    ).toEqual({ parent: null, allowed: true, takes: ["c"] })
    // In outer, around b only: inner is outer's too, but not in the frame.
    expect(frameFor(items, { x: 550, y: 50, width: 400, height: 300 })).toEqual(
      { parent: "outer", allowed: true, takes: ["b"] }
    )
  })

  it("takes a section with its contents, if it holds no sections", () => {
    expect(
      frameFor([lone, c], { x: 1900, y: -100, width: 1500, height: 1200 })
    ).toEqual({ parent: null, allowed: true, takes: ["lone", "c"] })
    expect(
      frameFor(items, { x: -10, y: -10, width: 1100, height: 700 }).takes
    ).toEqual([])
  })

  it("is not allowed in a section that lies in a section", () => {
    expect(
      frameFor(items, { x: 120, y: 150, width: 200, height: 200 })
    ).toEqual({ parent: "inner", allowed: false, takes: [] })
  })

  it("does not take a section into a section", () => {
    // A frame in outer around inner: the new section lies in outer, so a
    // section in it would be three deep; inner stays where it is.
    expect(frameFor(items, { x: 50, y: 50, width: 900, height: 500 })).toEqual({
      parent: "outer",
      allowed: true,
      takes: ["b"],
    })
  })
})

describe("placeIn", () => {
  it("puts an item at the first free place inside, below the header", () => {
    const s = section("s", { x: 0, y: 0, width: 600, height: 400 })
    expect(placeIn([s], s, { width: 240, height: 112 })).toEqual({
      x: 24,
      y: SECTION_HEADER + 24,
      grow: null,
    })
    const first = card("first", { parent: "s", x: 24, y: SECTION_HEADER + 24 })
    expect(placeIn([s, first], s, { width: 240, height: 112 })).toEqual({
      x: 24 + 264,
      y: SECTION_HEADER + 24,
      grow: null,
    })
  })

  it("grows the section when nothing inside is free", () => {
    const s = section("s", { x: 0, y: 0, width: 300, height: 200 })
    const first = card("first", { parent: "s", x: 24, y: SECTION_HEADER + 24 })
    const spot = placeIn([s, first], s, { width: 240, height: 112 })
    expect(spot.x).toBe(24)
    expect(spot.y).toBe(SECTION_HEADER + 24 + 136)
    expect(spot.grow).toEqual({ width: 300, height: spot.y + 112 + 24 })
  })

  it("widens the section for an item wider than it", () => {
    const s = section("s", { x: 0, y: 0, width: 200, height: 400 })
    expect(placeIn([s], s, { width: 480, height: 112 }).grow).toEqual({
      width: 528,
      height: 400,
    })
  })
})

describe("topmost, withContents and landings (dragging)", () => {
  const byId = new Map(items.map((i) => [i.clientId, i]))

  it("keeps only the dragged items whose section is not dragged too", () => {
    expect(topmost([inner, a, c], byId).map((i) => i.clientId)).toEqual([
      "inner",
      "c",
    ])
  })

  it("moves what a dragged section holds by as much, and a selected card once", () => {
    // outer dragged by (10, 20); a (in inner) is dragged by React Flow too.
    const places = withContents(
      items,
      new Map([
        ["outer", { x: 10, y: 20 }],
        ["a", { x: 160, y: 180 }],
      ])
    )
    expect(Object.fromEntries(places)).toEqual({
      outer: { x: 10, y: 20 },
      a: { x: 160, y: 180 },
      inner: { x: 110, y: 120 },
      b: { x: 610, y: 120 },
    })
  })

  it("lands each dragged item that moves on its own", () => {
    const places = withContents(
      items,
      new Map([
        ["c", { x: 150, y: 160 }],
        ["a", { x: 3000, y: 3000 }],
      ])
    )
    expect(landings(items, places)).toEqual([
      { clientId: "c", section: "inner" },
      { clientId: "a", section: null },
    ])
  })

  it("judges each landing after the ones before it: never three deep", () => {
    // s1 lies over s2 (not in it); both are dragged into big.
    const big = section("big", { x: 0, y: 0, width: 5000, height: 5000 })
    const s2 = section("s2", { x: 6000, y: 0, width: 800, height: 600 })
    const s1 = section("s1", { x: 6100, y: 100, width: 300, height: 200 })
    const list = [big, s2, s1]
    const places = withContents(
      list,
      new Map([
        ["s2", { x: 100, y: 100 }],
        ["s1", { x: 150, y: 150 }],
      ])
    )
    // Each on its own would land in the smallest section: s2 in big, s1 in
    // s2. Together that is three deep; s1, judged after s2 landed, may not
    // go into s2 any more and lands in big.
    expect(landings(list, places)).toEqual([
      { clientId: "s2", section: "big" },
      { clientId: "s1", section: "big" },
    ])
  })

  it("can stop at the first dragged item, for the highlight", () => {
    const places = new Map([
      ["c", { x: 150, y: 160 }],
      ["b", { x: 3000, y: 3000 }],
    ])
    expect(landings(items, places, { first: true })).toHaveLength(1)
  })
})

describe("a closed section (an archived project's, #219)", () => {
  const closed = section("closed", { x: 3000, projectId: 7, closed: true })
  const inClosed = card("in-closed", { x: 3100, y: 100 })
  const all: Item[] = [closed, inClosed]

  it("takes no task card, by drop or by the menu", () => {
    expect(canHold(all, closed, inClosed)).toBe(false)
    expect(dropTarget(all, inClosed, shownRect(inClosed))).toBeNull()
    expect(sectionTargets(all, [inClosed])).toEqual([])
  })

  it("still takes a section, which changes no task", () => {
    const plain = section("plain", { x: 3100, y: 100, width: 200, height: 200 })
    expect(canHold([closed, plain], closed, plain)).toBe(true)
  })
})
