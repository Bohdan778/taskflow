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
    expect(layout.get(1)).toEqual({ column: 0, columns: 1, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 0, columns: 1, offset: 0 })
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
    expect(layout.get(1)).toEqual({ column: 0, columns: 2, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2, offset: 0 })
  })

  it("puts events that overlap in time side by side", () => {
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 60 },
        { id: 2, top: 570, height: 60 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 2, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2, offset: 0 })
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
    expect(layout.get(1)).toEqual({ column: 0, columns: 2, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2, offset: 0 })
    expect(layout.get(3)).toEqual({ column: 0, columns: 2, offset: 0 })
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
    expect(layout.get(3)).toEqual({ column: 0, columns: 1, offset: 0 })
  })

  it("orders equal events by id", () => {
    const layout = layoutDay(
      [
        { id: 7, top: 540, height: 30 },
        { id: 3, top: 540, height: 30 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(3)).toEqual({ column: 0, columns: 2, offset: 0 })
    expect(layout.get(7)).toEqual({ column: 1, columns: 2, offset: 0 })
  })

  it("pushes a long event below a short one before it, at full width", () => {
    // Standup 09:45-10:00 is drawn until 10:07:30; the meeting from 10:00
    // starts 7.5 minutes lower instead of taking half the width for 2 hours.
    const layout = layoutDay(
      [
        { id: 1, top: 585, height: 15 },
        { id: 2, top: 600, height: 120 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 1, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 0, columns: 1, offset: 7.5 })
  })

  it("pushes a long event below short events side by side", () => {
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 15 },
        { id: 2, top: 555, height: 15 },
        { id: 3, top: 570, height: 60 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 2, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2, offset: 0 })
    expect(layout.get(3)).toEqual({ column: 0, columns: 1, offset: 7.5 })
  })

  it("keeps an event side by side when pushing would leave it under a chip's height", () => {
    // 30 minutes less 7.5 is 22.5: no more than the least chip, so no room.
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 15 },
        { id: 2, top: 555, height: 30 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 2, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 2, offset: 0 })
  })

  it("does not push an event that overlaps another in time", () => {
    // 09:00-10:00 really runs on until 09:30 is over: side by side.
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 60 },
        { id: 2, top: 585, height: 15 },
        { id: 3, top: 590, height: 120 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(3)?.offset).toBe(0)
    expect(layout.get(3)?.columns).toBe(layout.get(1)?.columns)
  })

  it("does not push an event when the next one starts above where it would go", () => {
    // 09:15 would be pushed to 09:22:30, but 09:16 starts above that: pushed,
    // the 09:16 chip would land on the full-width 09:00 one. All side by side.
    const layout = layoutDay(
      [
        { id: 1, top: 540, height: 15 },
        { id: 2, top: 555, height: 105 },
        { id: 3, top: 556, height: 14 },
      ],
      MIN_HEIGHT
    )
    expect(layout.get(1)).toEqual({ column: 0, columns: 3, offset: 0 })
    expect(layout.get(2)).toEqual({ column: 1, columns: 3, offset: 0 })
    expect(layout.get(3)).toEqual({ column: 2, columns: 3, offset: 0 })
  })
})
