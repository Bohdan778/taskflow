import { describe, expect, it } from "vitest"

import {
  addConnector,
  applyConnectorResult,
  attachedTo,
  buildConnectorBatch,
  changeConnector,
  connectorData,
  connectorsOf,
  DEFAULT_CONNECTOR,
  emptyConnectors,
  connectorSides,
  facingSide,
  itemUnder,
  removeConnectors,
  restoreConnectors,
  settleConnectors,
  type ServerConnector,
} from "@/features/canvas/connectors"
import type { ServerItem } from "@/features/canvas/sync"

function item(id: number): ServerItem {
  return {
    id,
    client_id: `c-${id}`,
    kind: "task",
    task_id: id,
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
  }
}

function line(
  id: number,
  source: number,
  target: number,
  data: Partial<ServerConnector["data"]> = {}
): ServerConnector {
  return {
    id,
    client_id: `l-${id}`,
    source_id: source,
    target_id: target,
    data: { ...DEFAULT_CONNECTOR, ...data },
  }
}

const items = [item(1), item(2), item(3)]
const all = new Set(["c-1", "c-2", "c-3"])
const none = new Set<string>()

describe("connectorsOf", () => {
  it("draws the server's lines between items by client_id", () => {
    expect(connectorsOf(items, [line(10, 1, 2)], emptyConnectors, all)).toEqual(
      [
        {
          clientId: "l-10",
          id: 10,
          source: "c-1",
          target: "c-2",
          data: DEFAULT_CONNECTOR,
        },
      ]
    )
  })

  it("lays the overlay on them: new lines, new data, lines taken off", () => {
    let o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-2",
      target: "c-3",
      data: { arrows: "both" },
    })
    o = changeConnector(o, "l-10", { ...DEFAULT_CONNECTOR, label: "next" })
    o = removeConnectors(o, ["l-11"])
    const drawn = connectorsOf(items, [line(10, 1, 2), line(11, 1, 3)], o, all)
    expect(drawn.map((l) => [l.clientId, l.data.label, l.data.arrows])).toEqual(
      [
        ["l-10", "next", "end"],
        ["new", "", "both"],
      ]
    )
  })

  it("leaves out a line whose item is not drawn or not on the server", () => {
    const o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-1",
      target: "gone",
    })
    expect(
      connectorsOf(
        items,
        [line(10, 1, 2), line(11, 1, 99)],
        o,
        new Set(["c-1", "c-3"])
      )
    ).toEqual([])
  })

  it("fills in defaults for data saved before a field existed", () => {
    expect(
      connectorData({ color: "teal", label: "x", source_side: "up" })
    ).toEqual({ ...DEFAULT_CONNECTOR, color: "teal", label: "x" })
  })
})

describe("removeConnectors", () => {
  it("forgets a new line that never went out", () => {
    const o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-1",
      target: "c-2",
    })
    expect(removeConnectors(o, ["new"]).size).toBe(0)
  })
})

describe("attachedTo", () => {
  it("lists the lines with an end on the items", () => {
    const lines = connectorsOf(
      items,
      [line(10, 1, 2), line(11, 2, 3), line(12, 3, 1)],
      emptyConnectors,
      all
    )
    expect(attachedTo(lines, new Set(["c-2"]))).toEqual(["l-10", "l-11"])
  })
})

describe("buildConnectorBatch", () => {
  it("sends deletes, creates by client_id and updates of the data", () => {
    let o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-1",
      target: "card-in-batch",
    })
    o = changeConnector(o, "l-10", { ...DEFAULT_CONNECTOR, line: "dashed" })
    o = removeConnectors(o, ["l-11"])

    const batch = buildConnectorBatch(
      items,
      [line(10, 1, 2), line(11, 1, 3)],
      o,
      new Set(["card-in-batch"]),
      none
    )

    expect(batch.body).toEqual({
      delete: [11],
      create: [
        {
          client_id: "new",
          source_client_id: "c-1",
          target_client_id: "card-in-batch",
          data: DEFAULT_CONNECTOR,
        },
      ],
      update: [{ id: 10, data: { ...DEFAULT_CONNECTOR, line: "dashed" } }],
    })
    expect([...batch.covers.keys()].sort()).toEqual(["l-10", "l-11", "new"])
    expect(batch.overlay.get("new")?.sent).toBe(true)
  })

  it("keeps a new line whose item waits for a later batch", () => {
    const o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-1",
      target: "later",
    })
    const batch = buildConnectorBatch(items, [], o, none, new Set(["later"]))
    expect(batch.body).toBeNull()
    expect(batch.overlay.get("new")).toBeDefined()
    expect(batch.covers.size).toBe(0)
  })

  it("forgets a new line whose item is gone", () => {
    const o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-1",
      target: "gone",
    })
    const batch = buildConnectorBatch(items, [], o, none, none)
    expect(batch.body).toBeNull()
    expect(batch.overlay.size).toBe(0)
  })

  it("sends a line taken off before its id came back as its create again", () => {
    let o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-1",
      target: "c-2",
    })
    o = buildConnectorBatch(items, [], o, none, none).overlay
    o = removeConnectors(o, ["new"])

    const batch = buildConnectorBatch(items, [], o, none, none)

    expect(batch.body?.create?.map((c) => c.client_id)).toEqual(["new"])
    expect(batch.covers.has("new")).toBe(false)
    expect(batch.overlay.get("new")?.removed).toBe(true)
    // Once the server's answer gives it an id, the delete goes.
    const next = buildConnectorBatch(
      items,
      [{ ...line(20, 1, 2), client_id: "new" }],
      batch.overlay,
      none,
      none
    )
    expect(next.body).toEqual({ delete: [20] })
  })

  it("drops an entry for a line gone from the server", () => {
    const o = changeConnector(emptyConnectors, "l-99", DEFAULT_CONNECTOR)
    const batch = buildConnectorBatch(items, [], o, none, none)
    expect(batch.body).toBeNull()
    expect(batch.overlay.size).toBe(0)
  })
})

describe("settleConnectors", () => {
  it("keeps an entry changed while its batch was out", () => {
    let o = addConnector(emptyConnectors, {
      clientId: "new",
      source: "c-1",
      target: "c-2",
    })
    const batch = buildConnectorBatch(items, [], o, none, none)
    o = changeConnector(batch.overlay, "new", {
      ...DEFAULT_CONNECTOR,
      label: "later",
    })
    expect(settleConnectors(o, batch.covers).get("new")?.data?.label).toBe(
      "later"
    )
    expect(settleConnectors(batch.overlay, batch.covers).size).toBe(0)
  })
})

describe("applyConnectorResult", () => {
  it("takes off deleted, skipped and cascaded lines and puts in saved ones", () => {
    const before = [
      line(10, 1, 2),
      line(11, 1, 3),
      line(12, 2, 3),
      line(13, 1, 2),
    ]
    const after = applyConnectorResult(
      before,
      [item(1), item(2)], // item 3 was deleted with the batch
      { connectors: { delete: [10] } },
      {
        items: [],
        ids: {},
        skipped: [],
        connectors: [line(13, 1, 2, { label: "x" }), line(14, 2, 1)],
        connector_ids: { "l-14": 14 },
        skipped_connectors: [],
        dropped_connectors: [],
      }
    )
    expect(after.map((c) => [c.id, c.data.label])).toEqual([
      [13, "x"],
      [14, ""],
    ])
  })
})

describe("facingSide", () => {
  const box = (x: number, y: number) => ({ x, y, width: 100, height: 50 })
  it("is the side toward the other item's middle", () => {
    expect(facingSide(box(0, 0), box(300, 20))).toBe("right")
    expect(facingSide(box(300, 0), box(0, 20))).toBe("left")
    expect(facingSide(box(0, 0), box(10, 300))).toBe("bottom")
    expect(facingSide(box(0, 300), box(10, 0))).toBe("top")
  })
})

describe("itemUnder", () => {
  const base = { id: 1, parent: null, z: 0 }
  const section = {
    ...base,
    kind: "section" as const,
    clientId: "outer",
    x: 0,
    y: 0,
    width: 800,
    height: 600,
    data: { name: "Outer", collapsed: false },
    projectId: null,
  }
  const inner = {
    ...section,
    clientId: "inner",
    parent: "outer",
    x: 50,
    y: 50,
    width: 400,
    height: 300,
  }
  const card = {
    ...base,
    kind: "task" as const,
    clientId: "card",
    taskId: 7,
    parent: "inner",
    x: 100,
    y: 100,
    width: 240,
    height: 112,
  }
  const all = [section, inner, card]

  it("takes the card, then the inner section, then the outer one", () => {
    const none = new Set<string>()
    expect(itemUnder(all, none, { x: 120, y: 120 })?.clientId).toBe("card")
    expect(itemUnder(all, none, { x: 60, y: 300 })?.clientId).toBe("inner")
    expect(itemUnder(all, none, { x: 700, y: 500 })?.clientId).toBe("outer")
    expect(itemUnder(all, none, { x: 900, y: 900 })).toBeUndefined()
  })

  it("takes a stroke around the card only on its line (#224)", () => {
    // A stroke on top, its box over the card: a diagonal across it.
    const drawing = {
      ...base,
      kind: "drawing" as const,
      clientId: "drawing",
      parent: null,
      z: 9,
      x: 90,
      y: 90,
      width: 300,
      height: 300,
      data: {
        points: [
          [0, 0],
          [300, 300],
        ] as [number, number][],
        size: "m" as const,
        color: "default" as const,
      },
    }
    const none = new Set<string>()
    const items = [...all, drawing]
    expect(itemUnder(items, none, { x: 300, y: 120 })?.clientId).toBe("card")
    expect(itemUnder(items, none, { x: 150, y: 150 })?.clientId).toBe("drawing")
  })

  it("skips hidden items and the hidden part of a collapsed section", () => {
    const collapsed = { ...inner, data: { name: "Inner", collapsed: true } }
    const items = [section, collapsed, card]
    expect(
      itemUnder(items, new Set(["card"]), { x: 120, y: 120 })?.clientId
    ).toBe("outer")
    expect(
      itemUnder(items, new Set(["card"]), { x: 60, y: 60 })?.clientId
    ).toBe("inner")
  })
})

describe("restoreConnectors (#225)", () => {
  const back = {
    clientId: "l-1",
    id: 1,
    source: "c-1",
    target: "c-2",
    data: { ...DEFAULT_CONNECTOR, label: "back" },
  }

  it("brings back a line the server no longer has as a create", () => {
    const overlay = restoreConnectors(emptyConnectors, [], [back])
    expect(
      buildConnectorBatch(items, [], overlay, new Set(), new Set()).body
    ).toEqual({
      create: [
        {
          client_id: "l-1",
          source_client_id: "c-1",
          target_client_id: "c-2",
          data: back.data,
        },
      ],
    })
  })

  it("one the server still has is an update of its data, and a delete if taken off", () => {
    const server = [line(1, 1, 2)]
    const overlay = restoreConnectors(
      removeConnectors(emptyConnectors, ["l-1"]),
      server,
      [back]
    )
    expect(
      buildConnectorBatch(items, server, overlay, new Set(), new Set()).body
    ).toEqual({ update: [{ id: 1, data: back.data }] })
    expect(
      buildConnectorBatch(
        items,
        server,
        removeConnectors(overlay, ["l-1"]),
        new Set(),
        new Set()
      ).body
    ).toEqual({ delete: [1] })
  })
})

describe("connectorSides", () => {
  const box = (x: number, y: number, width = 100, height = 50) => ({
    x,
    y,
    width,
    height,
  })
  const free = { source: null, target: null }

  it("joins the sides that face each other across the widest gap", () => {
    // Side by side, one a little higher.
    expect(connectorSides(box(0, 0), box(300, 20), free)).toEqual({
      source: "right",
      target: "left",
    })
    expect(connectorSides(box(300, 0), box(0, 20), free)).toEqual({
      source: "left",
      target: "right",
    })
    // One above the other.
    expect(connectorSides(box(0, 0), box(10, 300), free)).toEqual({
      source: "bottom",
      target: "top",
    })
    expect(connectorSides(box(0, 300), box(10, 0), free)).toEqual({
      source: "top",
      target: "bottom",
    })
  })

  it("goes by the gap, not the middles, for a wide item", () => {
    // A wide rectangle and a card above it, over its right part: their
    // middles are farther apart across than down, but the card is right
    // above the rectangle, so the line goes up and not out of its side.
    const wide = box(0, 200, 600, 250)
    const card = box(560, 0, 240, 110)
    expect(connectorSides(wide, card, free)).toEqual({
      source: "top",
      target: "bottom",
    })
  })

  it("keeps a picked side while the other item lies beyond it", () => {
    expect(
      connectorSides(box(0, 0), box(300, 200), {
        source: "right",
        target: null,
      })
    ).toEqual({ source: "right", target: "left" })
    expect(
      connectorSides(box(0, 0), box(300, 200), {
        source: "right",
        target: "top",
      })
    ).toEqual({ source: "right", target: "top" })
  })

  it("turns a free source toward a held target side", () => {
    // The card's picked left side faces the box on its left: the box's
    // free end takes its right side.
    expect(
      connectorSides(box(0, 0), box(300, 200), { source: null, target: "left" })
    ).toEqual({ source: "right", target: "left" })
  })

  it("counts touching items as facing, and a tie in gaps goes across", () => {
    // Edge to edge: the picked right side still faces the other item.
    expect(
      connectorSides(box(0, 0), box(100, 0), { source: "right", target: null })
    ).toEqual({ source: "right", target: "left" })
    // As far across as down: the line goes across.
    expect(connectorSides(box(0, 0), box(150, 100), free)).toEqual({
      source: "right",
      target: "left",
    })
  })

  it("lets a picked side go once the line would turn back through its item", () => {
    // The line was started from the card's right side (the hook in #410):
    // with the rectangle below and to the left of it, the right side faces
    // away, so both ends meet the sides that face each other.
    const card = box(950, 0, 245, 110)
    const rect = box(0, 140, 450, 250)
    expect(
      connectorSides(card, rect, { source: "right", target: "right" })
    ).toEqual({ source: "left", target: "right" })
    expect(
      connectorSides(rect, card, { source: "left", target: "right" })
    ).toEqual({ source: "right", target: "left" })
  })

  it("goes by the middles when the items overlap", () => {
    // Overlapping items: no side faces the other; the middles decide.
    expect(connectorSides(box(0, 0), box(40, 10), free)).toEqual({
      source: "right",
      target: "left",
    })
    // A picked side stays: with the items on top of each other no side
    // faces the other, so none would do better.
    const section = box(0, 0, 600, 400)
    const inside = box(100, 100)
    expect(
      connectorSides(section, inside, { source: "left", target: null })
    ).toEqual({ source: "left", target: "right" })
  })
})
