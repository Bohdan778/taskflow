import { describe, expect, it } from "vitest"

import {
  addCard,
  applyResult,
  buildBatch,
  cardsOf,
  changeCards,
  dropAddedCards,
  emptyOverlay,
  removeCards,
  settle,
  type ServerItem,
} from "@/features/canvas/sync"

function item(
  id: number,
  taskId: number,
  over: Partial<ServerItem> = {}
): ServerItem {
  return {
    id,
    client_id: `c-${id}`,
    kind: "task",
    task_id: taskId,
    project_id: null,
    parent_id: null,
    x: 0,
    y: 0,
    width: 240,
    height: 112,
    z: 0,
    data: {},
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
    ...over,
  }
}

const geometry = { x: 10, y: 20, width: 240, height: 112, z: 1 }

describe("cardsOf", () => {
  it("lays the overlay over the server's items", () => {
    const items = [item(1, 7), item(2, 8)]
    let overlay = changeCards(emptyOverlay, [
      { clientId: "c-1", fields: { x: 300 } },
    ])
    overlay = removeCards(overlay, ["c-2"])
    overlay = addCard(overlay, { clientId: "new", taskId: 9, ...geometry })
    expect(cardsOf(items, overlay)).toEqual([
      expect.objectContaining({ clientId: "c-1", id: 1, taskId: 7, x: 300 }),
      expect.objectContaining({ clientId: "new", id: null, taskId: 9, x: 10 }),
    ])
  })

  it("keeps a local move over data reloaded from the server", () => {
    const overlay = changeCards(emptyOverlay, [
      { clientId: "c-1", fields: { x: 300, y: 40 } },
    ])
    const reloaded = [item(1, 7, { x: 5, y: 5, width: 300 })]
    expect(cardsOf(reloaded, overlay)).toEqual([
      expect.objectContaining({ x: 300, y: 40, width: 300 }),
    ])
  })

  it("does not draw a moved card whose task was deleted elsewhere", () => {
    const overlay = changeCards(emptyOverlay, [
      { clientId: "c-1", fields: { x: 300 } },
    ])
    expect(cardsOf([], overlay)).toEqual([])
  })
})

describe("buildBatch", () => {
  it("has nothing to send without changes", () => {
    expect(buildBatch([item(1, 7)], emptyOverlay).body).toBeNull()
  })

  it("sends deletes, creates and updates in one batch", () => {
    let overlay = changeCards(emptyOverlay, [
      { clientId: "c-1", fields: { x: 1 } },
      { clientId: "c-1", fields: { y: 2 } },
    ])
    overlay = removeCards(overlay, ["c-2"])
    overlay = addCard(overlay, { clientId: "new", taskId: 9, ...geometry })
    const batch = buildBatch([item(1, 7), item(2, 8)], overlay)
    expect(batch.body).toEqual({
      items: {
        delete: [2],
        create: [{ kind: "task", client_id: "new", task_id: 9, ...geometry }],
        update: [{ id: 1, x: 1, y: 2 }],
      },
    })
    expect(batch.overlay.get("new")?.sent).toBe(true)
    expect([...batch.covers.keys()].sort()).toEqual(["c-1", "c-2", "new"])
  })

  it("forgets a card added and taken off before it went out", () => {
    let overlay = addCard(emptyOverlay, {
      clientId: "new",
      taskId: 9,
      ...geometry,
    })
    overlay = removeCards(overlay, ["new"])
    expect(overlay.size).toBe(0)
    expect(buildBatch([], overlay).body).toBeNull()
  })

  it("adds a card again before deleting it when its answer was lost", () => {
    // The add went out and failed: the server may have the card already.
    let overlay = buildBatch(
      [],
      addCard(emptyOverlay, { clientId: "new", taskId: 9, ...geometry })
    ).overlay
    overlay = removeCards(overlay, ["new"])
    const first = buildBatch([], overlay)
    expect(first.body?.items?.create).toHaveLength(1)
    expect(first.body?.items?.delete).toBeUndefined()
    // The repeat answered with the card's id: now it can go.
    const saved = item(30, 9, { client_id: "new" })
    const second = buildBatch([saved], settle(first.overlay, first.covers))
    expect(second.body).toEqual({ items: { delete: [30] } })
  })

  it("holds back a task added again until its lost card is taken off", () => {
    // Card A went out and its answer was lost; A was taken off and the task
    // put on again as card B. Both adds in one batch would be a 409.
    let overlay = buildBatch(
      [],
      addCard(emptyOverlay, { clientId: "a", taskId: 9, ...geometry })
    ).overlay
    overlay = removeCards(overlay, ["a"])
    overlay = addCard(overlay, { clientId: "b", taskId: 9, ...geometry })
    const first = buildBatch([], overlay)
    expect(first.body?.items?.create?.map((c) => c.client_id)).toEqual(["a"])
    expect(first.covers.has("b")).toBe(false)
    // A's id is known now: A goes, B comes, in that order on the server.
    const saved = item(30, 9, { client_id: "a" })
    const second = buildBatch([saved], settle(first.overlay, first.covers))
    expect(second.body).toEqual({
      items: {
        delete: [30],
        create: [{ kind: "task", client_id: "b", task_id: 9, ...geometry }],
      },
    })
  })

  it("drops edits of cards gone from the server", () => {
    const overlay = changeCards(emptyOverlay, [
      { clientId: "c-1", fields: { x: 1 } },
    ])
    const batch = buildBatch([], overlay)
    expect(batch.body).toBeNull()
    expect(batch.overlay.size).toBe(0)
  })
})

describe("settle", () => {
  it("keeps a card moved while its batch was out", () => {
    const sent = buildBatch(
      [item(1, 7)],
      changeCards(emptyOverlay, [{ clientId: "c-1", fields: { x: 1 } }])
    )
    const movedMeanwhile = changeCards(sent.overlay, [
      { clientId: "c-1", fields: { x: 50 } },
    ])
    const left = settle(movedMeanwhile, sent.covers)
    expect(left.get("c-1")?.fields).toEqual({ x: 50 })
    expect(buildBatch([item(1, 7)], left).body).toEqual({
      items: { update: [{ id: 1, x: 50 }] },
    })
  })

  it("drops what the batch saved", () => {
    const sent = buildBatch(
      [item(1, 7)],
      changeCards(emptyOverlay, [{ clientId: "c-1", fields: { x: 1 } }])
    )
    expect(settle(sent.overlay, sent.covers).size).toBe(0)
  })

  it("sends an added card moved in flight as an update once it is saved", () => {
    const sent = buildBatch(
      [],
      addCard(emptyOverlay, { clientId: "new", taskId: 9, ...geometry })
    )
    const moved = changeCards(sent.overlay, [
      { clientId: "new", fields: { x: 99 } },
    ])
    const left = settle(moved, sent.covers)
    const saved = item(30, 9, { client_id: "new", ...geometry })
    expect(buildBatch([saved], left).body).toEqual({
      items: { update: [{ id: 30, ...geometry, x: 99 }] },
    })
  })
})

describe("dropAddedCards", () => {
  it("forgets added cards of the given tasks the server lacks", () => {
    let overlay = addCard(emptyOverlay, {
      clientId: "a",
      taskId: 9,
      ...geometry,
    })
    overlay = addCard(overlay, { clientId: "b", taskId: 10, ...geometry })
    const { overlay: left, dropped } = dropAddedCards(overlay, [], new Set([9]))
    expect(dropped).toBe(1)
    expect([...left.keys()]).toEqual(["b"])
  })
})

describe("applyResult", () => {
  it("puts the saved items in and takes deleted and skipped ones out", () => {
    const items = [item(1, 7), item(2, 8), item(3, 9)]
    const next = applyResult(
      items,
      {
        items: {
          delete: [2],
          update: [
            { id: 1, x: 5 },
            { id: 3, x: 6 },
          ],
        },
      },
      {
        items: [item(1, 7, { x: 5 }), item(4, 10, { client_id: "new" })],
        ids: { new: 4 },
        skipped: [3],
      }
    )
    expect(next.map((i) => [i.id, i.x])).toEqual([
      [1, 5],
      [4, 0],
    ])
  })
})
