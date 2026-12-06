import type { KeyboardCoordinateGetter, UniqueIdentifier } from "@dnd-kit/core"
import { describe, expect, it } from "vitest"

import { boardKeyboardCoordinates } from "@/features/tasks/keyboard"

type Args = Parameters<KeyboardCoordinateGetter>[1]
type Rect = ReturnType<typeof rect>

function rect(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height }
}

/** A card's column (its SortableContext id), index in it and box. */
type Card = { id: number; column: string; index: number; box: Rect }

/**
 * The board as measured in the browser: columns 368 px wide with 12 px of
 * padding (the empty Done column is shorter), and the cards given.
 */
function boardArgs(cards: Card[], activeId: number): Args {
  const rects = new Map<UniqueIdentifier, Rect>([
    ["column:todo", rect(280, 164, 368, 400)],
    ["column:in_progress", rect(664, 164, 368, 400)],
    ["column:done", rect(1048, 164, 368, 130)],
    ...cards.map((card): [number, Rect] => [card.id, card.box]),
  ])
  const data = new Map(
    cards.map((card) => [
      card.id,
      {
        current: {
          sortable: {
            containerId: card.column,
            index: card.index,
            items: cards
              .filter((other) => other.column === card.column)
              .map((other) => other.id),
          },
        },
      },
    ])
  )
  const entries = [...rects.keys()].map((id) => ({
    id,
    key: String(id),
    disabled: false,
    node: { current: document.createElement("div") },
    rect: { current: rects.get(id)! },
    data: data.get(id as number) ?? { current: undefined },
  }))
  const active = rects.get(activeId)!
  return {
    active: activeId,
    currentCoordinates: { x: active.left, y: active.top },
    context: {
      active: { id: activeId, data: data.get(activeId), rect: { current: {} } },
      collisionRect: active,
      droppableRects: rects,
      droppableContainers: {
        getEnabled: () => entries,
        get: (id: unknown) => entries.find((entry) => entry.id === id),
      },
      over: { id: activeId, rect: active, data: data.get(activeId) },
      scrollableAncestors: [],
    },
  } as unknown as Args
}

const key = (code: string) =>
  new KeyboardEvent("keydown", {
    code,
  }) as unknown as Parameters<KeyboardCoordinateGetter>[0]

const inProgress = (id: number, index: number): Card => ({
  id,
  column: "column:in_progress",
  index,
  box: rect(676, 208 + index * 85, 344, 77),
})

describe("boardKeyboardCoordinates", () => {
  it("moves a card left into the next column, not into its own", () => {
    // The card's own column starts 12 px left of it, so it counted as a
    // target to the left and won: the card stayed in Done.
    const done: Card = {
      id: 10,
      column: "column:done",
      index: 0,
      box: rect(1060, 208, 344, 77),
    }
    const to = boardKeyboardCoordinates(
      key("ArrowLeft"),
      boardArgs([inProgress(7, 0), done], 10)
    )
    expect(to).toBeDefined()
    expect(to!.x).toBeLessThan(1048)
  })

  it("moves a card up within its column, not into another", () => {
    // Every column's top is above the card, and the short empty Done
    // column was the closest of them.
    const to = boardKeyboardCoordinates(
      key("ArrowUp"),
      boardArgs([inProgress(7, 0), inProgress(10, 1)], 10)
    )
    expect(to).toEqual({ x: 676, y: 208 })
  })

  it("leaves the first card of a column where it is on ArrowUp", () => {
    const to = boardKeyboardCoordinates(
      key("ArrowUp"),
      boardArgs([inProgress(10, 0), inProgress(7, 1)], 10)
    )
    expect(to).toBeUndefined()
  })
})
