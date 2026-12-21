import { describe, expect, it } from "vitest"

import {
  addCard,
  addElement,
  addSection,
  applyResult,
  buildBatch,
  cardsOf,
  changeCards,
  changeItems,
  dropAddedCards,
  dropSectionMoves,
  dropSectionProjects,
  emptyOverlay,
  itemsOf,
  removeCards,
  removeItems,
  resizedTo,
  restoreItems,
  settle,
  type Item,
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
        connectors: [],
        connector_ids: {},
        skipped_connectors: [],
        dropped_connectors: [],
      }
    )
    expect(next.map((i) => [i.id, i.x])).toEqual([
      [1, 5],
      [4, 0],
    ])
  })
})

function section(id: number, over: Partial<ServerItem> = {}): ServerItem {
  return item(id, 0, {
    kind: "section",
    task_id: null,
    width: 600,
    height: 400,
    data: { name: `S${id}`, collapsed: false },
    ...over,
  })
}

describe("sections (#218)", () => {
  it("draws sections and gives each item its section's client_id", () => {
    const items = [
      section(1),
      section(2, { parent_id: 1, data: { name: "Inner" } }),
      item(3, 7, { parent_id: 2 }),
      item(4, 8, { parent_id: 99 }), // a section not loaded: none
    ]
    expect(itemsOf(items, emptyOverlay)).toEqual([
      expect.objectContaining({
        kind: "section",
        clientId: "c-1",
        parent: null,
        data: { name: "S1", collapsed: false },
      }),
      expect.objectContaining({
        kind: "section",
        clientId: "c-2",
        parent: "c-1",
        data: { name: "Inner", collapsed: false },
      }),
      expect.objectContaining({ kind: "task", taskId: 7, parent: "c-2" }),
      expect.objectContaining({ kind: "task", taskId: 8, parent: null }),
    ])
    expect(cardsOf(items, emptyOverlay).map((c) => c.taskId)).toEqual([7, 8])
  })

  it("lays a new section, its name and a card's new section over the server", () => {
    let overlay = addSection(emptyOverlay, {
      clientId: "s-new",
      parent: null,
      data: { name: "Ideas", collapsed: false },
      ...geometry,
      width: 500,
    })
    overlay = changeItems(overlay, [
      { clientId: "c-1", fields: { parent: "s-new" } },
      {
        clientId: "c-2",
        fields: { data: { name: "Renamed", collapsed: true } },
      },
    ])
    expect(itemsOf([item(1, 7), section(2)], overlay)).toEqual([
      expect.objectContaining({ clientId: "c-1", parent: "s-new" }),
      expect.objectContaining({
        clientId: "c-2",
        data: { name: "Renamed", collapsed: true },
      }),
      expect.objectContaining({
        kind: "section",
        clientId: "s-new",
        id: null,
        width: 500,
        data: { name: "Ideas", collapsed: false },
      }),
    ])
  })

  it("saves a section drawn around a card in one batch, by client_id", () => {
    let overlay = addSection(emptyOverlay, {
      clientId: "s-new",
      parent: null,
      data: { name: "Ideas", collapsed: false },
      ...geometry,
    })
    overlay = changeItems(overlay, [
      { clientId: "c-1", fields: { parent: "s-new" } },
    ])
    overlay = addCard(overlay, {
      clientId: "new",
      taskId: 9,
      parent: "s-new",
      ...geometry,
    })
    expect(buildBatch([item(1, 7)], overlay).body).toEqual({
      items: {
        create: [
          {
            kind: "section",
            client_id: "s-new",
            ...geometry,
            data: { name: "Ideas", collapsed: false },
          },
          {
            kind: "task",
            client_id: "new",
            task_id: 9,
            ...geometry,
            parent_client_id: "s-new",
          },
        ],
        update: [{ id: 1, parent_client_id: "s-new" }],
      },
    })
  })

  it("takes an item out of its section with parent_client_id null", () => {
    const overlay = changeItems(emptyOverlay, [
      { clientId: "c-1", fields: { parent: null, x: 5 } },
    ])
    expect(
      buildBatch([item(1, 7, { parent_id: 2 }), section(2)], overlay).body
    ).toEqual({ items: { update: [{ id: 1, x: 5, parent_client_id: null }] } })
  })

  it("forgets a section removed before it went out", () => {
    let overlay = addSection(emptyOverlay, {
      clientId: "s-new",
      parent: null,
      data: { name: "Ideas", collapsed: false },
      ...geometry,
    })
    overlay = removeItems(overlay, ["s-new"])
    expect(overlay.size).toBe(0)
  })

  it("sends a section removed after its lost answer as the repeat, then the delete", () => {
    const overlay = addSection(emptyOverlay, {
      clientId: "s-new",
      parent: null,
      data: { name: "Ideas", collapsed: false },
      ...geometry,
    })
    const first = buildBatch([], overlay)
    // The answer was lost; the section is taken off.
    const removed = removeItems(first.overlay, ["s-new"])
    const again = buildBatch([], removed)
    expect(again.body?.items?.create).toEqual([
      expect.objectContaining({ kind: "section", client_id: "s-new" }),
    ])
    expect(again.body?.items?.delete).toBeUndefined()
    const saved = [section(60, { client_id: "s-new" })]
    expect(buildBatch(saved, again.overlay).body).toEqual({
      items: { delete: [60] },
    })
  })
})

describe("itemsOf and a section that is gone", () => {
  it("puts an item whose section is no longer drawn in none", () => {
    // The overlay says c-1 lies in c-2, a section deleted in another tab.
    const overlay = changeItems(emptyOverlay, [
      { clientId: "c-1", fields: { parent: "c-2" } },
    ])
    expect(itemsOf([item(1, 7)], overlay)).toEqual([
      expect.objectContaining({ clientId: "c-1", parent: null }),
    ])
  })
})

describe("dropSectionMoves", () => {
  it("takes back the sections' moves into sections, nothing else", () => {
    let overlay = addSection(emptyOverlay, {
      clientId: "s-new",
      parent: "c-2",
      data: { name: "New", collapsed: false },
      ...geometry,
    })
    overlay = changeItems(overlay, [
      { clientId: "c-2", fields: { parent: "c-3" } },
      { clientId: "c-3", fields: { parent: null, x: 5 } },
      { clientId: "c-1", fields: { parent: "c-2" } },
    ])
    const items = [item(1, 7), section(2), section(3)]
    const { overlay: next, dropped } = dropSectionMoves(items, overlay)
    expect(dropped).toBe(3)
    expect(next.has("c-2")).toBe(false)
    expect(next.get("c-3")?.fields).toEqual({ x: 5 })
    expect(next.get("c-1")?.fields).toEqual({ parent: "c-2" })
    expect(next.get("s-new")?.fields.parent).toBeUndefined()
    expect(buildBatch(items, next).body?.items?.create?.[0]).not.toHaveProperty(
      "parent_client_id"
    )
  })

  it("changes nothing without section moves", () => {
    const overlay = changeItems(emptyOverlay, [
      { clientId: "c-1", fields: { parent: "c-2" } },
    ])
    expect(dropSectionMoves([item(1, 7), section(2)], overlay)).toEqual({
      overlay,
      dropped: 0,
    })
  })
})

describe("project sections (#219)", () => {
  const data = { name: "Backend", collapsed: false }

  it("draws a section's project from the server and from the overlay", () => {
    const items = [
      item(1, 0, { kind: "section", task_id: null, project_id: 4, data }),
    ]
    const overlay = addSection(emptyOverlay, {
      clientId: "new",
      parent: null,
      data,
      projectId: 5,
      ...geometry,
    })
    expect(itemsOf(items, overlay)).toEqual([
      expect.objectContaining({ clientId: "c-1", projectId: 4 }),
      expect.objectContaining({ clientId: "new", projectId: 5 }),
    ])
    expect(
      itemsOf(
        items,
        addSection(emptyOverlay, {
          clientId: "p",
          parent: null,
          data,
          ...geometry,
        })
      )[1]
    ).toEqual(expect.objectContaining({ clientId: "p", projectId: null }))
  })

  it("sends the project of a new project section, none for a plain one", () => {
    let overlay = addSection(emptyOverlay, {
      clientId: "proj",
      parent: null,
      data,
      projectId: 5,
      ...geometry,
    })
    overlay = addSection(overlay, {
      clientId: "plain",
      parent: null,
      data,
      ...geometry,
    })
    const create = buildBatch([], overlay).body!.items!.create!
    expect(create[0]).toEqual(expect.objectContaining({ project_id: 5 }))
    expect(create[1]).not.toHaveProperty("project_id")
  })

  it("makes new project sections the server lacks plain after a 404", () => {
    let overlay = addSection(emptyOverlay, {
      clientId: "proj",
      parent: null,
      data,
      projectId: 5,
      ...geometry,
    })
    overlay = buildBatch([], overlay).overlay
    const { overlay: next, dropped } = dropSectionProjects([], overlay)
    expect(dropped).toBe(1)
    const create = buildBatch([], next).body!.items!.create!
    expect(create[0]).not.toHaveProperty("project_id")
    expect(create[0]).toEqual(expect.objectContaining({ data }))
    expect(dropSectionProjects([], next).dropped).toBe(0)
  })

  it("keeps the sections of projects that still exist", () => {
    let overlay = addSection(emptyOverlay, {
      clientId: "kept",
      parent: null,
      data,
      projectId: 4,
      ...geometry,
    })
    overlay = addSection(overlay, {
      clientId: "gone",
      parent: null,
      data,
      projectId: 5,
      ...geometry,
    })
    const { overlay: next, dropped } = dropSectionProjects(
      [],
      overlay,
      new Set([4])
    )
    expect(dropped).toBe(1)
    const create = buildBatch([], next).body!.items!.create!
    expect(create[0]).toMatchObject({ client_id: "kept", project_id: 4 })
    expect(create[1]).not.toHaveProperty("project_id")
  })
})

describe("notes and text (#222)", () => {
  const note = item(5, 0, {
    kind: "note",
    task_id: null,
    width: 200,
    height: 120,
    data: { text: "Ask Artem", color: "blue" },
  })
  const text = item(6, 0, {
    kind: "text",
    task_id: null,
    width: 90,
    height: 32,
    data: { text: "Launch", size: "xl", bold: true, color: "default" },
  })

  it("draws them from the server with their data", () => {
    expect(itemsOf([note, text], emptyOverlay)).toEqual([
      expect.objectContaining({
        kind: "note",
        clientId: "c-5",
        width: 200,
        data: { text: "Ask Artem", color: "blue" },
      }),
      expect.objectContaining({
        kind: "text",
        clientId: "c-6",
        data: { text: "Launch", size: "xl", bold: true, color: "default" },
      }),
    ])
  })

  it("lays an edited text over the server's", () => {
    const overlay = changeItems(emptyOverlay, [
      {
        clientId: "c-5",
        fields: { data: { text: "Ask Artem today", color: "green" } },
      },
    ])
    expect(itemsOf([note], overlay)[0]).toEqual(
      expect.objectContaining({
        data: { text: "Ask Artem today", color: "green" },
      })
    )
    expect(buildBatch([note], overlay).body).toEqual({
      items: {
        update: [{ id: 5, data: { text: "Ask Artem today", color: "green" } }],
      },
    })
  })

  it("creates a new note and a new text in a section", () => {
    let overlay = addElement(emptyOverlay, {
      clientId: "n",
      kind: "note",
      parent: "s",
      data: { text: "", color: "yellow" },
      ...geometry,
    })
    overlay = addElement(overlay, {
      clientId: "t",
      kind: "text",
      parent: null,
      data: { text: "Hi", size: "m", bold: false, color: "red" },
      ...geometry,
    })
    expect(itemsOf([], overlay)).toEqual([
      expect.objectContaining({ kind: "note", clientId: "n", id: null }),
      expect.objectContaining({ kind: "text", clientId: "t", id: null }),
    ])
    expect(buildBatch([], overlay).body).toEqual({
      items: {
        create: [
          {
            client_id: "n",
            kind: "note",
            parent_client_id: "s",
            ...geometry,
            data: { text: "", color: "yellow" },
          },
          {
            client_id: "t",
            kind: "text",
            ...geometry,
            data: { text: "Hi", size: "m", bold: false, color: "red" },
          },
        ],
      },
    })
  })

  it("forgets a note taken off before it went out", () => {
    const overlay = removeItems(
      addElement(emptyOverlay, {
        clientId: "n",
        kind: "note",
        parent: null,
        data: { text: "", color: "yellow" },
        ...geometry,
      }),
      ["n"]
    )
    expect(overlay.size).toBe(0)
  })
})

describe("shapes (#223)", () => {
  const shape = item(8, 0, {
    kind: "shape",
    task_id: null,
    width: 160,
    height: 100,
    data: { shape: "ellipse", fill: "green", border: "none", text: "Start" },
  })

  it("draws them from the server with their data, unknown values at defaults", () => {
    const odd = item(9, 0, {
      kind: "shape",
      task_id: null,
      data: { shape: "star", fill: "#fff" },
    })
    expect(itemsOf([shape, odd], emptyOverlay)).toEqual([
      expect.objectContaining({
        kind: "shape",
        clientId: "c-8",
        width: 160,
        height: 100,
        data: {
          shape: "ellipse",
          fill: "green",
          border: "none",
          text: "Start",
        },
      }),
      expect.objectContaining({
        kind: "shape",
        clientId: "c-9",
        data: { shape: "rectangle", fill: "blue", border: "default", text: "" },
      }),
    ])
  })

  it("sends a resize and a new kind as an update", () => {
    const data = {
      shape: "diamond",
      fill: "green",
      border: "none",
      text: "Start",
    } as const
    const overlay = changeItems(emptyOverlay, [
      { clientId: "c-8", fields: { width: 300, height: 24, data } },
    ])
    expect(itemsOf([shape], overlay)[0]).toEqual(
      expect.objectContaining({ width: 300, height: 24, data })
    )
    expect(buildBatch([shape], overlay).body).toEqual({
      items: { update: [{ id: 8, width: 300, height: 24, data }] },
    })
  })

  it("creates a new shape in a section", () => {
    const data = {
      shape: "rounded",
      fill: "none",
      border: "red",
      text: "",
    } as const
    const overlay = addElement(emptyOverlay, {
      clientId: "sh",
      kind: "shape",
      parent: "s",
      data,
      ...geometry,
    })
    expect(itemsOf([], overlay)).toEqual([
      expect.objectContaining({
        kind: "shape",
        clientId: "sh",
        id: null,
        data,
      }),
    ])
    expect(buildBatch([], overlay).body).toEqual({
      items: {
        create: [
          {
            client_id: "sh",
            kind: "shape",
            parent_client_id: "s",
            ...geometry,
            data,
          },
        ],
      },
    })
  })
})

describe("drawings (#224)", () => {
  const points: [number, number][] = [
    [3, 3],
    [53, 63.3],
  ]
  const drawing = item(10, 0, {
    kind: "drawing",
    task_id: null,
    width: 56,
    height: 67,
    data: { points, size: "l", color: "red" },
  })

  it("draws them from the server with their points", () => {
    expect(itemsOf([drawing], emptyOverlay)).toEqual([
      expect.objectContaining({
        kind: "drawing",
        clientId: "c-10",
        width: 56,
        height: 67,
        data: { points, size: "l", color: "red" },
      }),
    ])
  })

  it("sends a new color and a move as an update", () => {
    const data = { points, size: "s", color: "blue" } as const
    const overlay = changeItems(emptyOverlay, [
      { clientId: "c-10", fields: { x: 500, data } },
    ])
    expect(buildBatch([drawing], overlay).body).toEqual({
      items: { update: [{ id: 10, x: 500, data }] },
    })
  })

  it("creates a new drawing in a section", () => {
    const data = { points, size: "m", color: "default" } as const
    const overlay = addElement(emptyOverlay, {
      clientId: "d",
      kind: "drawing",
      parent: "s",
      data,
      ...geometry,
    })
    expect(itemsOf([], overlay)).toEqual([
      expect.objectContaining({
        kind: "drawing",
        clientId: "d",
        id: null,
        data,
      }),
    ])
    expect(buildBatch([], overlay).body).toEqual({
      items: {
        create: [
          {
            client_id: "d",
            kind: "drawing",
            parent_client_id: "s",
            ...geometry,
            data,
          },
        ],
      },
    })
  })
})

describe("resizedTo", () => {
  it("keeps a shape at least 24 by 24, in whole pixels (#223)", () => {
    expect(resizedTo("shape", { width: 301.6, height: 80.2 })).toEqual({
      width: 302,
      height: 80,
    })
    expect(resizedTo("shape", { width: 3, height: 10 })).toEqual({
      width: 24,
      height: 24,
    })
  })

  it("keeps a section at least 160 by 96", () => {
    expect(resizedTo("section", { width: 40, height: 40 })).toEqual({
      width: 160,
      height: 96,
    })
  })
})

describe("restoreItems (#225)", () => {
  const note: Item = {
    kind: "note",
    clientId: "c-5",
    id: 5,
    parent: "c-9",
    x: 40,
    y: 50,
    width: 200,
    height: 100,
    z: 3,
    data: { text: "Back", color: "pink" },
  }

  it("brings back an item the server no longer has as a create", () => {
    const overlay = restoreItems(emptyOverlay, [], [note])
    const { body } = buildBatch([], overlay)
    expect(body?.items?.create).toEqual([
      expect.objectContaining({
        client_id: "c-5",
        kind: "note",
        x: 40,
        parent_client_id: "c-9",
        data: { text: "Back", color: "pink" },
      }),
    ])
    expect(itemsOf([], overlay)).toEqual([
      expect.objectContaining({ clientId: "c-5", x: 40, z: 3 }),
    ])
  })

  it("one whose delete has not gone out yet is an update of every field", () => {
    const server = [
      item(5, 0, { client_id: "c-5", kind: "note", task_id: null }),
    ]
    let overlay = removeItems(emptyOverlay, ["c-5"])
    overlay = restoreItems(overlay, server, [note])
    const { body } = buildBatch(server, overlay)
    expect(body?.items?.delete).toBeUndefined()
    expect(body?.items?.update).toEqual([
      expect.objectContaining({ id: 5, x: 40, z: 3, parent_client_id: "c-9" }),
    ])
  })

  it("one the server has is never just forgotten when taken off again", () => {
    const server = [
      item(5, 0, { client_id: "c-5", kind: "note", task_id: null }),
    ]
    const overlay = removeItems(restoreItems(emptyOverlay, server, [note]), [
      "c-5",
    ])
    expect(buildBatch(server, overlay).body?.items?.delete).toEqual([5])
  })

  it("a card keeps its task and a project section its project", () => {
    const card: Item = { ...note, kind: "task", taskId: 7, parent: null }
    const section: Item = {
      ...note,
      kind: "section",
      clientId: "c-6",
      parent: null,
      data: { name: "Backend", collapsed: false },
      projectId: 4,
    }
    const overlay = restoreItems(emptyOverlay, [], [card, section])
    expect(buildBatch([], overlay).body?.items?.create).toEqual([
      expect.objectContaining({ kind: "task", task_id: 7 }),
      expect.objectContaining({ kind: "section", project_id: 4 }),
    ])
  })
})
