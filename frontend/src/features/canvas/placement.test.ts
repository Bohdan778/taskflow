import { describe, expect, it } from "vitest"

import { freeSpot } from "@/features/canvas/placement"

const size = { width: 240, height: 112 }

describe("freeSpot", () => {
  it("centres the card on the point when nothing is there", () => {
    expect(freeSpot([], { x: 500, y: 300 }, size)).toEqual({ x: 380, y: 244 })
  })

  it("puts the next card in the nearest free place: below, then above", () => {
    const first = { x: 380, y: 244, ...size }
    const second = freeSpot([first], { x: 500, y: 300 }, size)
    expect(second).toEqual({ x: 380, y: 380 })
    const third = freeSpot(
      [first, { ...second, ...size }],
      { x: 500, y: 300 },
      size
    )
    expect(third).toEqual({ x: 380, y: 108 })
  })

  it("never puts a card over another", () => {
    const cards = [{ x: 380, y: 244, ...size }]
    for (let i = 0; i < 12; i++) {
      const spot = freeSpot(cards, { x: 500, y: 300 }, size)
      for (const c of cards) {
        const apart =
          spot.x >= c.x + c.width ||
          c.x >= spot.x + size.width ||
          spot.y >= c.y + c.height ||
          c.y >= spot.y + size.height
        expect(apart).toBe(true)
      }
      cards.push({ ...spot, ...size })
    }
  })
})
