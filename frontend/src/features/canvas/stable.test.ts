/** The same node objects from one draw to the next (#228). */
import { describe, expect, it } from "vitest"

import { keepSame, sameNode } from "@/features/canvas/stable"

const onClick = () => {}
const task = { id: 1 }
const node = (id: string, x = 0, extra: Record<string, unknown> = {}) => ({
  id,
  type: "task",
  position: { x, y: 10 },
  selected: false,
  data: { task, onClick },
  ...extra,
})

describe("sameNode", () => {
  it("takes equal fields, positions and data by their parts as the same", () => {
    expect(sameNode(node("a"), node("a"))).toBe(true)
  })

  it("sees a move, a new flag, a new field or other data", () => {
    expect(sameNode(node("a"), node("a", 5))).toBe(false)
    expect(sameNode(node("a"), node("a", 0, { selected: true }))).toBe(false)
    expect(sameNode(node("a"), node("a", 0, { width: 240 }))).toBe(false)
    expect(
      sameNode(node("a"), node("a", 0, { data: { task, onClick: () => {} } }))
    ).toBe(false)
    expect(
      sameNode(
        node("a", 0, { measured: { width: 1, height: 2 } }),
        node("a", 0, { measured: { width: 1, height: 3 } })
      )
    ).toBe(false)
  })

  it("compares data one level down: a task object is kept by reference", () => {
    expect(
      sameNode(
        node("a", 0, { data: { task, onClick } }),
        node("a", 0, { data: { task, onClick } })
      )
    ).toBe(true)
    expect(
      sameNode(node("a"), node("a", 0, { data: { task: { id: 1 }, onClick } }))
    ).toBe(false)
  })
})

describe("keepSame", () => {
  it("gives back the earlier object of a node that did not change", () => {
    const cache = new Map()
    const [a1, b1] = keepSame(cache, [node("a"), node("b")])
    const [a2, b2] = keepSame(cache, [node("a"), node("b", 30)])
    expect(a2).toBe(a1)
    expect(b2).not.toBe(b1)
    expect(b2.position.x).toBe(30)
  })

  it("forgets nodes that are gone, so a node back later is new", () => {
    const cache = new Map()
    const [a1] = keepSame(cache, [node("a")])
    keepSame(cache, [node("b")])
    expect(cache.has("a")).toBe(false)
    const [a3] = keepSame(cache, [node("a")])
    expect(a3).not.toBe(a1)
  })

  it("keeps the order and the length of the list", () => {
    const cache = new Map()
    const out = keepSame(cache, [node("b"), node("a"), node("c")])
    expect(out.map((n) => n.id)).toEqual(["b", "a", "c"])
  })
})
