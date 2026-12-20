import { describe, expect, it } from "vitest"

import { generateCanvas, reparent, sectionAt } from "./model"

const outer = { id: "outer", rect: { x: 0, y: 0, width: 900, height: 600 } }
const inner = { id: "inner", rect: { x: 40, y: 300, width: 400, height: 200 } }

describe("sectionAt", () => {
  it("picks the innermost section that holds the point", () => {
    expect(sectionAt([outer, inner], { x: 100, y: 400 })).toBe("inner")
    expect(sectionAt([inner, outer], { x: 100, y: 400 })).toBe("inner")
  })

  it("picks the outer section outside the inner one", () => {
    expect(sectionAt([outer, inner], { x: 800, y: 100 })).toBe("outer")
  })

  it("is null on the open canvas", () => {
    expect(sectionAt([outer, inner], { x: 1000, y: 100 })).toBeNull()
  })
})

describe("reparent", () => {
  it("makes the position relative to the section and puts the card after it", () => {
    const nodes = generateCanvas(2)
    const moved = reparent(
      nodes,
      "task-1",
      "section-inner",
      { x: 200, y: 500 },
      { x: 40, y: 340 }
    )
    const card = moved.at(-1)!
    expect(card.id).toBe("task-1")
    expect(card.parentId).toBe("section-inner")
    expect(card.position).toEqual({ x: 160, y: 160 })
    expect(moved.findIndex((n) => n.id === "section-inner")).toBeLessThan(
      moved.length - 1
    )
  })

  it("takes the card out of its section with its canvas position", () => {
    const inside = reparent(
      generateCanvas(1),
      "task-1",
      "section-project",
      { x: 10, y: 10 },
      { x: 0, y: 0 }
    )
    const out = reparent(inside, "task-1", null, { x: 1200, y: 40 }, null)
    const card = out.find((n) => n.id === "task-1")!
    expect(card.parentId).toBeUndefined()
    expect(card.position).toEqual({ x: 1200, y: 40 })
  })

  it("keeps every parent before its children", () => {
    const nodes = generateCanvas(3)
    const index = new Map(nodes.map((n, i) => [n.id, i]))
    for (const node of nodes) {
      if (node.parentId)
        expect(index.get(node.parentId)!).toBeLessThan(index.get(node.id)!)
    }
  })
})
