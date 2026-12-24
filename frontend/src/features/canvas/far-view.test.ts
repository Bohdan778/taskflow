import { describe, expect, it } from "vitest"

import {
  farView,
  miniMapBox,
  miniMapView,
  roundedRect,
  type FarLooks,
} from "@/features/canvas/far-view"
import type { Card, Item, Note, Section } from "@/features/canvas/sync"

const base = { id: 1, parent: null, z: 0 }

function card(clientId: string, x: number, y: number, taskId = 1): Card {
  return {
    ...base,
    clientId,
    kind: "task",
    taskId,
    x,
    y,
    width: 240,
    height: 112,
  }
}

function note(clientId: string, x: number, y: number, color = "yellow"): Note {
  return {
    ...base,
    clientId,
    kind: "note",
    x,
    y,
    width: 160,
    height: 96,
    data: { text: "", color } as Note["data"],
  }
}

function section(clientId: string, projectId: number | null): Section {
  return {
    ...base,
    clientId,
    kind: "section",
    x: -100,
    y: -100,
    width: 600,
    height: 400,
    projectId,
    data: { name: "S", collapsed: false } as Section["data"],
  }
}

const looks = (over: Partial<FarLooks> = {}): FarLooks => ({
  sizeOf: (item: Item) => ({ width: item.width, height: item.height }),
  projectColor: (id) => (id === 7 ? "#3b82f6" : null),
  card: (taskId) => ({
    projectId: taskId === 2 ? 7 : null,
    status: taskId === 3 ? "done" : "todo",
  }),
  archived: () => false,
  ...over,
})

describe("farView", () => {
  it("is empty without items", () => {
    expect(farView([], looks()).paths).toEqual([])
  })

  it("spans the items' bounds and draws from their top left", () => {
    const view = farView([card("a", 100, 50), card("b", 500, 300)], looks())
    expect(view).toMatchObject({ x: 100, y: 50, width: 640, height: 362 })
    const cards = view.paths.find((p) => p.key === "card-open")
    // Both cards in one path, the first at the bounds' corner.
    expect(cards?.d.startsWith("M12.5 0.5")).toBe(true)
    expect(cards?.d.match(/M/g)).toHaveLength(2)
  })

  it("groups the items by their look, not one element each", () => {
    const items = Array.from({ length: 300 }, (_, i) =>
      i % 3 === 0 ? note(`n${i}`, i * 10, 0) : card(`c${i}`, i * 10, 200)
    )
    const view = farView(items, looks())
    // Cards, their bars and the notes: three paths for 300 items.
    expect(view.paths.map((p) => p.key)).toEqual([
      "card-open",
      "bar-",
      "note-yellow",
    ])
  })

  it("gives a card's bar its project's colour and a done card its tone", () => {
    const view = farView(
      [card("a", 0, 0, 1), card("b", 300, 0, 2), card("c", 600, 0, 3)],
      looks()
    )
    expect(view.paths.find((p) => p.fill === "#3b82f6")?.key).toBe(
      "bar-#3b82f6"
    )
    expect(view.paths.find((p) => p.key === "card-done")?.className).toContain(
      "canvas-far-card-done"
    )
  })

  it("draws sections first, a project section in its project's colour", () => {
    const view = farView([card("a", 0, 0), section("s", 7)], looks())
    expect(view.paths[0]).toMatchObject({
      key: "section-project-#3b82f6",
      stroke: "#3b82f6",
    })
    // An archived project's section takes no colour.
    const archived = farView([section("s", 7)], looks({ archived: () => true }))
    expect(archived.paths[0]).toMatchObject({ key: "section-archived-" })
    expect(archived.paths[0].stroke).toBeUndefined()
  })

  it("takes the measured size of an item sized by its content", () => {
    const view = farView(
      [note("n", 0, 0)],
      looks({ sizeOf: () => ({ width: 300, height: 150 }) })
    )
    expect(view).toMatchObject({ width: 300, height: 150 })
  })

  it("draws shapes by their kind, drawings by their points, texts as a line", () => {
    const shape = (kind: string, x: number): Item =>
      ({
        ...base,
        clientId: `s${x}`,
        kind: "shape",
        x,
        y: 0,
        width: 100,
        height: 60,
        data: { shape: kind, fill: "blue", border: "default", text: "" },
      }) as Item
    const drawing = {
      ...base,
      clientId: "d",
      kind: "drawing",
      x: 0,
      y: 100,
      width: 50,
      height: 50,
      data: {
        points: [
          [0, 0],
          [50, 50],
        ],
        size: "l",
        color: "red",
      },
    } as Item
    const text = {
      ...base,
      clientId: "t",
      kind: "text",
      x: 0,
      y: 200,
      width: 80,
      height: 20,
      data: { text: "Hi", size: "m", bold: false, color: "default" },
    } as Item
    const view = farView(
      [shape("ellipse", 0), shape("diamond", 200), drawing, text],
      looks()
    )
    const shapes = view.paths.find((p) => p.key === "shape-blue-default")!
    expect(shapes.className).toContain("canvas-shape-fill-blue")
    // The ellipse as two arcs, the diamond as four corners.
    expect(shapes.d).toContain("a49 29 0 1 0 98 0")
    expect(shapes.d).toContain("L299 30")
    expect(view.paths.find((p) => p.key === "drawing-red-l")).toMatchObject({
      d: "M0 100 L50 150",
      strokeWidth: 8,
    })
    expect(view.paths.find((p) => p.key === "text-default")?.className).toBe(
      "canvas-far-text canvas-text canvas-text-default"
    )
  })

  it("draws the lines from middle to middle, under the cards, by colour", () => {
    const view = farView([card("a", 0, 0), card("b", 400, 0)], looks(), [
      { source: "a", target: "b", color: "blue" },
      { source: "a", target: "gone", color: "blue" },
    ])
    expect(view.paths[0]).toMatchObject({
      key: "line-blue",
      className: "canvas-far-line canvas-connector canvas-connector-blue",
      d: "M120 56L520 56",
    })
  })

  it("draws an archived task's card in its own tone", () => {
    const view = farView(
      [card("a", 0, 0, 4)],
      looks({ card: () => ({ projectId: null, status: "archived" }) })
    )
    expect(view.paths.map((p) => p.key)).toEqual(["card-archived", "bar-"])
  })
})

describe("roundedRect", () => {
  it("rounds no corner wider than half the box", () => {
    expect(roundedRect(0, 0, 10, 4, 12)).toBe(
      "M2 0h6a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2 -2v0a2 2 0 0 1 2 -2z"
    )
    expect(roundedRect(0, 0, 10, 4, 0)).toBe("M0 0h10v4h-10z")
  })
})

describe("miniMapView", () => {
  it("draws boxes for items and frames for sections, with their bounds", () => {
    const view = miniMapView(
      [card("a", 0, 0), section("s", null)],
      looks().sizeOf
    )
    expect(view.bounds).toEqual({ x: -100, y: -100, width: 600, height: 400 })
    expect(view.boxes).toBe("M0 0h240v112h-240z")
    expect(view.frames).toBe("M-100 -100h600v400h-600z")
  })

  it("has no bounds without items", () => {
    expect(miniMapView([], looks().sizeOf).bounds).toBeNull()
  })
})

describe("miniMapBox", () => {
  const size = { width: 200, height: 150 }

  it("fits the items and the view together, with a margin", () => {
    const box = miniMapBox(
      { x: 0, y: 0, width: 4000, height: 1000 },
      { x: 0, y: 0, width: 1000, height: 1000 },
      size
    )
    // 20 canvas units a pixel, and 5 pixels of margin on each side.
    expect(box.width).toBe(4000 + 200)
    expect(box.x).toBe(-100)
    expect(box.scale).toBe(21)
    // Taller than the items: centred.
    expect(box.y + box.height / 2).toBe(500)
  })

  it("follows the view out past the items", () => {
    const box = miniMapBox(
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 5000, y: 0, width: 1000, height: 750 },
      size
    )
    expect(box.x).toBeLessThan(0)
    expect(box.x + box.width).toBeGreaterThan(6000)
  })
})
