import { describe, expect, it } from "vitest"

import { layoutDay } from "@/features/calendar/layout"

// What the day and week views pass: MIN_EVENT_PX / HOUR_PX * 60 = 18 / 48 * 60.
const MIN_HEIGHT = 22.5

describe("layoutDay", () => {
  it("gives events that do not overlap the full width", () => {
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 60 },
        { id: 2, top: 600, height: 60 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 1 })
    expect(layout.get(2)).toEqual({ column: 0, columns: 1 })
  })

  it("puts back-to-back short events side by side", () => {
    // Each is drawn 22.5 minutes tall, so the second starts under the first.
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 15 },
        { id: 2, top: 555, height: 15 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 2 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2 })
  })

  it("puts events that overlap in time side by side", () => {
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 60 },
        { id: 2, top: 570, height: 60 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 2 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2 })
  })

  it("reuses a column freed in the same cluster", () => {
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 60 },
        { id: 2, top: 570, height: 60 },
        { id: 3, top: 610, height: 30 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 2 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2 })
    expect(layout.get(3)).toEqual({ column: 0, columns: 2 })
  })

  it("sizes each cluster on its own", () => {
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 60 },
        { id: 2, top: 570, height: 60 },
        { id: 3, top: 840, height: 60 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)?.columns).toBe(2)
    expect(layout.get(2)?.columns).toBe(2)
    expect(layout.get(3)).toEqual({ column: 0, columns: 1 })
  })

  it("orders equal events by id", () => {
    const layout = layoutDay(
      [
        { id: 7, top: 540, height: 30 },
        { id: 3, top: 540, height: 30 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(3)).toEqual({ column: 0, columns: 2 })
    expect(layout.get(7)).toEqual({ column: 1, columns: 2 })
  })
})
