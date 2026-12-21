/**
 * Copy, paste and Duplicate (#225, spec 6.2): what a copy takes, how
 * pasted text is checked, and what a paste makes.
 */
import { describe, expect, it } from "vitest"

import {
  CLIP_MARK,
  clipText,
  copyOf,
  parseClip,
  pasteOf,
  pastePlace,
  type Clip,
} from "@/features/canvas/clipboard"
import type { Connector } from "@/features/canvas/connectors"
import type { Item } from "@/features/canvas/sync"

const base = { id: 1, parent: null, z: 0, width: 200, height: 100 }

const section: Item = {
  ...base,
  kind: "section",
  clientId: "s",
  x: 100,
  y: 100,
  width: 600,
  height: 400,
  data: { name: "Plan", collapsed: false },
  projectId: 4,
}
const card: Item = {
  ...base,
  kind: "task",
  clientId: "c",
  x: 140,
  y: 180,
  width: 240,
  height: 112,
  z: 3,
  taskId: 7,
  parent: "s",
}
const noteIn: Item = {
  ...base,
  kind: "note",
  clientId: "n",
  x: 400,
  y: 180,
  z: 5,
  data: { text: "Ask Artem", color: "pink" },
  parent: "s",
}
const outside: Item = {
  ...base,
  kind: "text",
  clientId: "t",
  x: 900,
  y: 900,
  z: 2,
  data: { text: "Far", size: "m", bold: false, color: "default" },
}
const items = [section, card, noteIn, outside]

const lineOf = (id: string, source: string, target: string): Connector => ({
  clientId: id,
  id: 1,
  source,
  target,
  data: {
    arrows: "end",
    line: "solid",
    color: "red",
    label: "asks",
    source_side: null,
    target_side: null,
  },
})
const lines = [lineOf("l1", "c", "n"), lineOf("l2", "n", "t")]

const where = { canvasId: 3, id: "copy-1" }

describe("copyOf", () => {
  it("takes a section with what it holds, and the lines between them", () => {
    const clip = copyOf(items, lines, ["s"], where)!
    expect(clip.mark).toBe(CLIP_MARK)
    expect(clip.origin).toEqual({ x: 100, y: 100 })
    expect(clip.items.map((i) => [i.key, i.x, i.y, i.parent])).toEqual([
      ["s", 0, 0, null],
      ["c", 40, 80, "s"],
      ["n", 300, 80, "s"],
    ])
    expect(clip.lines).toEqual([
      { source: "c", target: "n", data: lines[0].data },
    ])
  })

  it("an item copied without its section lies in none", () => {
    const clip = copyOf(items, lines, ["n"], where)!
    expect(clip.items).toEqual([
      expect.objectContaining({ key: "n", x: 0, y: 0, parent: null }),
    ])
    expect(clip.lines).toEqual([])
  })

  it("is null with nothing selected", () => {
    expect(copyOf(items, lines, ["gone"], where)).toBeNull()
  })
})

describe("parseClip", () => {
  const clip = copyOf(items, lines, ["s", "t"], where)!

  it("reads back a copy", () => {
    expect(parseClip(clipText(clip))).toEqual(clip)
  })

  it("is null for other text", () => {
    expect(parseClip("hello")).toBeNull()
    expect(parseClip('{"mark":"other"}')).toBeNull()
    expect(parseClip(`{"mark":"${CLIP_MARK}"`)).toBeNull()
    expect(parseClip(JSON.stringify({ ...clip, version: 2 }))).toBeNull()
  })

  it("drops broken items and lines, and brings sizes and texts within limits", () => {
    const raw = {
      ...clip,
      items: [
        {
          key: "a",
          kind: "note",
          x: 0,
          y: 0,
          width: 9999,
          height: 1,
          z: 0,
          data: { text: "x".repeat(3000) },
        },
        {
          key: "b",
          kind: "task",
          x: 0,
          y: 0,
          width: 100,
          height: 50,
          z: 0,
          taskId: -1,
        },
        { key: "c", kind: "rocket", x: 0, y: 0, width: 10, height: 10, z: 0 },
        { key: "d", kind: "shape", x: "1", y: 0, width: 10, height: 10, z: 0 },
        {
          key: "e",
          kind: "section",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          z: 0,
          data: { name: "  " },
        },
        {
          key: "f",
          kind: "drawing",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          z: 0,
          data: {
            points: [
              [5, 5],
              [50, -3],
            ],
          },
        },
        { key: "a", kind: "note", x: 0, y: 0, width: 200, height: 100, z: 0 },
      ],
      lines: [
        { source: "a", target: "zzz", data: {} },
        { source: "a", target: "e", data: { label: "y".repeat(300) } },
      ],
    }
    const parsed = parseClip(JSON.stringify(raw))!
    expect(parsed.items.map((i) => i.key)).toEqual(["a", "e", "f"])
    const [note, sec, drawing] = parsed.items
    expect(note).toMatchObject({ width: 480, height: 40 })
    expect(note.kind === "note" && note.data.text).toHaveLength(2000)
    expect(sec).toMatchObject({
      width: 160,
      height: 96,
      data: { name: "Section" },
      projectId: null,
    })
    expect(drawing.kind === "drawing" && drawing.data.points).toEqual([
      [5, 5],
      [10, 0],
    ])
    expect(parsed.lines).toHaveLength(1)
    expect(parsed.lines[0].data.label).toHaveLength(100)
  })

  it("cuts texts by characters, never inside one, and trims names as the API does", () => {
    const emoji = "🙂"
    const raw = {
      ...clip,
      items: [
        {
          key: "a",
          kind: "note",
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          z: 0,
          data: { text: emoji.repeat(2001) },
        },
        {
          key: "b",
          kind: "section",
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          z: 0,
          data: { name: "\x1f Plan \x85" },
        },
        {
          key: "c",
          kind: "section",
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          z: 0,
          data: { name: "\x1c\x1d" },
        },
      ],
      lines: [{ source: "a", target: "b", data: { label: emoji.repeat(101) } }],
    }
    const parsed = parseClip(JSON.stringify(raw))!
    const [note, plan, empty] = parsed.items
    expect(note.kind === "note" && note.data.text).toBe(emoji.repeat(2000))
    expect(plan.kind === "section" && plan.data.name).toBe("Plan")
    expect(empty.kind === "section" && empty.data.name).toBe("Section")
    expect(parsed.lines[0].data.label).toBe(emoji.repeat(100))
  })

  it("never nests three deep, and a parent must be a copied section", () => {
    const raw = {
      ...clip,
      items: [
        {
          key: "outer",
          kind: "section",
          x: 0,
          y: 0,
          width: 900,
          height: 900,
          z: 0,
          parent: null,
          data: { name: "A" },
        },
        {
          key: "mid",
          kind: "section",
          x: 0,
          y: 0,
          width: 600,
          height: 600,
          z: 0,
          parent: "outer",
          data: { name: "B" },
        },
        {
          key: "inner",
          kind: "section",
          x: 0,
          y: 0,
          width: 300,
          height: 300,
          z: 0,
          parent: "mid",
          data: { name: "C" },
        },
        {
          key: "n",
          kind: "note",
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          z: 0,
          parent: "x",
        },
        {
          key: "m",
          kind: "note",
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          z: 0,
          parent: "n",
        },
      ],
    }
    const parsed = parseClip(JSON.stringify(raw))!
    const parents = Object.fromEntries(
      parsed.items.map((i) => [i.key, i.parent])
    )
    expect(parents.n).toBeNull()
    expect(parents.m).toBeNull()
    // Some section lets go, so none is three deep.
    const depth = (key: string): number => {
      const p = parents[key]
      return p === null ? 1 : 1 + depth(p)
    }
    expect(
      Math.max(depth("outer"), depth("mid"), depth("inner"))
    ).toBeLessThanOrEqual(2)
  })
})

describe("pasteOf", () => {
  let n = 0
  const newId = () => `new-${++n}`

  it("makes new items at the place, sections first, layers on top in order", () => {
    n = 0
    const clip = copyOf(items, lines, ["s"], where)!
    const pasted = pasteOf(
      clip,
      { x: 1000, y: 2000 },
      {
        canAdd: () => true,
        top: 50,
        newId,
      }
    )
    const byKind = Object.fromEntries(pasted.items.map((i) => [i.kind, i]))
    expect(pasted.items[0].kind).toBe("section")
    expect(byKind.section).toMatchObject({
      x: 1000,
      y: 2000,
      parent: null,
      projectId: 4,
    })
    expect(byKind.task).toMatchObject({ x: 1040, y: 2080, z: 50, taskId: 7 })
    expect(byKind.note).toMatchObject({ x: 1300, z: 51 })
    expect(byKind.task.parent).toBe(byKind.section.clientId)
    expect(pasted.lines).toEqual([
      expect.objectContaining({
        source: byKind.task.clientId,
        target: byKind.note.clientId,
      }),
    ])
    expect(
      pasted.items.every((i) => i.id === null && i.clientId.startsWith("new-"))
    ).toBe(true)
    expect(pasted.skipped).toBe(0)
  })

  it("leaves out a card whose task it may not add, with its lines", () => {
    const clip = copyOf(items, lines, ["s"], where)!
    const pasted = pasteOf(
      clip,
      { x: 0, y: 0 },
      {
        canAdd: (taskId) => taskId !== 7,
        top: 0,
        newId,
      }
    )
    expect(pasted.items.map((i) => i.kind)).toEqual(["section", "note"])
    expect(pasted.lines).toEqual([])
    expect(pasted.skipped).toBe(1)
  })
})

describe("pastePlace", () => {
  const clip: Clip = copyOf(items, lines, ["n"], where)!
  const view = { x: 0, y: 0, width: 1000, height: 800 }

  it("on the same canvas, a step further each time while in view", () => {
    expect(pastePlace(clip, 3, 0, view)).toEqual({ x: 424, y: 204 })
    expect(pastePlace(clip, 3, 2, view)).toEqual({ x: 472, y: 252 })
  })

  it("elsewhere, or out of view, in the middle of the view", () => {
    expect(pastePlace(clip, 8, 0, view)).toEqual({ x: 400, y: 350 })
    expect(
      pastePlace(clip, 3, 0, { x: 5000, y: 5000, width: 1000, height: 800 })
    ).toEqual({ x: 5400, y: 5350 })
  })
})
