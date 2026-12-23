/**
 * Connectors in the canvas editor (#221): drawn between items, made with
 * "Connect to…" and with the Connector tool, styled and removed from the
 * line's own bar, and gone with their items. Dragging from a handle is
 * checked in a real browser; the logic is in connectors.test.ts.
 */
import { focusManager } from "@tanstack/react-query"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CanvasChanges } from "@/features/canvas/api"
import { storeViewport } from "@/features/canvas/viewport"
import { tokenStore } from "@/lib/auth/token-store"
import {
  canvasConnector,
  canvasItem,
  canvasSection,
  renderCanvasEditor,
  stubCanvasEditor,
} from "@/test/canvas"
import { stubReactFlowGeometry } from "@/test/react-flow"
import { allowSlowBoardRenders, task } from "@/test/tasks"

allowSlowBoardRenders()

let restore: () => void
beforeEach(() => {
  restore = stubReactFlowGeometry()
})
afterEach(() => {
  restore()
  vi.restoreAllMocks()
  localStorage.clear()
  tokenStore.clearToken("logout")
})

/**
 * Cards of tasks 1, 2 and 3 and the section "Ideas" (id 10); a line from
 * card 1 to card 2, labelled "then".
 */
function setup() {
  const ideas = canvasSection(10, "Ideas", { x: 0, y: 400, width: 600 })
  const stub = stubCanvasEditor(3, {
    items: [
      ideas,
      canvasItem(1, 1, { x: 0, y: 40 }),
      canvasItem(2, 2, { x: 400, y: 40 }),
      canvasItem(3, 3, { x: 800, y: 40 }),
    ],
    connectors: [canvasConnector(20, 1, 2, { label: "then" })],
    tasks: [
      task({ id: 1, title: "Design" }),
      task({ id: 2, title: "Build" }),
      task({ id: 3, title: "Ship" }),
    ],
  })
  return { ...stub, ideas }
}

const card = (name: string) => screen.findByRole("article", { name })
const node = (element: HTMLElement) =>
  element.closest<HTMLElement>(".react-flow__node")!
const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!
const line = (name: string) =>
  waitFor(() => {
    const edge = document.querySelector<HTMLElement>(
      `.react-flow__edge[aria-label="${name}"]`
    )
    expect(edge).not.toBeNull()
    return edge!
  })

/** Every connector change sent, all batches together. */
function sent(batches: CanvasChanges[]) {
  return {
    create: batches.flatMap((b) => b.connectors?.create ?? []),
    update: batches.flatMap((b) => b.connectors?.update ?? []),
    delete: batches.flatMap((b) => b.connectors?.delete ?? []),
  }
}

describe("canvas connectors", () => {
  it("draws the canvas's lines between their items, with the label", async () => {
    setup()
    renderCanvasEditor()
    await card("Design")
    const edge = await line("Line from “Design” to “Build”: then")
    expect(edge.querySelector(".canvas-connector")).toHaveAttribute(
      "data-arrows",
      "end"
    )
    expect(await screen.findByText("then")).toBeInTheDocument()
  })

  it("meets each item on the side that faces the other (#410)", async () => {
    // Card 1 lies left of card 2, but the line was started from card 1's
    // left side and ended on card 2's right one: kept, each would turn
    // back under its own card. The line goes between the facing sides.
    stubCanvasEditor(3, {
      items: [
        canvasItem(1, 1, { x: 0, y: 40 }),
        canvasItem(2, 2, { x: 400, y: 40 }),
      ],
      connectors: [
        canvasConnector(20, 1, 2, {
          source_side: "left",
          target_side: "right",
        }),
      ],
      tasks: [
        task({ id: 1, title: "Design" }),
        task({ id: 2, title: "Build" }),
      ],
    })
    renderCanvasEditor()
    await card("Design")
    const edge = await line("Line from “Design” to “Build”")
    const drawn = edge.querySelector(".canvas-connector")
    expect(drawn).toHaveAttribute("data-source-side", "right")
    expect(drawn).toHaveAttribute("data-target-side", "left")
  })

  it("connects the selected card to another with Connect to…", async () => {
    const { batches, connectors, ideas } = setup()
    renderCanvasEditor()
    fireEvent.click(await card("Ship"))
    await userEvent.click(
      await screen.findByRole("button", { name: "Connect to…" })
    )
    const menu = await screen.findByRole("menu")
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent)
    ).toEqual(["Section: Ideas", "Design", "Build"])
    await userEvent.click(
      within(menu).getByRole("menuitem", { name: "Section: Ideas" })
    )

    // The new line is selected: its bar is open.
    expect(await screen.findByText("1 line selected")).toBeInTheDocument()
    await line("Line from “Ship” to the section “Ideas”")
    await waitFor(() => expect(sent(batches).create).toHaveLength(1))
    const [create] = sent(batches).create
    expect(create).toMatchObject({
      source_client_id: canvasItem(3, 3).client_id,
      target_client_id: ideas.client_id,
      // No handle was picked: no side is kept, so each end follows the
      // side that faces the other item as they move.
      data: { arrows: "end", source_side: null, target_side: null },
    })
    expect(batches[0].items).toBeUndefined()
    await waitFor(() => expect(connectors).toHaveLength(2))
  })

  it("changes a line's arrows, style, color and label from its bar", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    fireEvent.click(await line("Line from “Design” to “Build”: then"))
    expect(await screen.findByText("1 line selected")).toBeInTheDocument()
    // The bar is named after the line for screen readers.
    expect(
      screen.getByRole("toolbar", {
        name: "Line from “Design” to “Build”: then",
      })
    ).toBeInTheDocument()

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Arrows" }),
      "both"
    )
    await userEvent.click(screen.getByRole("button", { name: "Dashed" }))
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Color" }),
      "teal"
    )
    const label = screen.getByRole("textbox", { name: "Label" })
    await userEvent.clear(label)
    await userEvent.type(label, "  after  {Enter}")

    await waitFor(() =>
      expect(sent(batches).update.at(-1)).toEqual({
        id: 20,
        data: {
          arrows: "both",
          line: "dashed",
          color: "teal",
          label: "after",
          source_side: null,
          target_side: null,
        },
      })
    )
    const edge = await line("Line from “Design” to “Build”: after")
    const drawn = edge.querySelector(".canvas-connector")!
    expect(drawn).toHaveAttribute("data-arrows", "both")
    expect(drawn).toHaveAttribute("data-line", "dashed")
    expect(drawn).toHaveClass("canvas-connector-teal")
  })

  it("removes a selected line with Delete and with its bar", async () => {
    const { batches, connectors } = setup()
    connectors.push(canvasConnector(21, 2, 3))
    renderCanvasEditor()
    fireEvent.click(await line("Line from “Design” to “Build”: then"))
    await screen.findByText("1 line selected")
    fireEvent.keyDown(pane(), { key: "Delete" })
    await waitFor(() => expect(sent(batches).delete).toEqual([20]))

    fireEvent.click(await line("Line from “Build” to “Ship”"))
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove line" })
    )
    await waitFor(() => expect(sent(batches).delete).toEqual([20, 21]))
    expect(document.querySelector(".react-flow__edge")).toBeNull()
    // The cards stay.
    expect(await card("Build")).toBeInTheDocument()
  })

  it("takes a card's lines away with the card", async () => {
    const { batches, connectors } = setup()
    renderCanvasEditor()
    await line("Line from “Design” to “Build”: then")
    fireEvent.click(await card("Build"))
    fireEvent.keyDown(node(await card("Build")), { key: "Delete" })

    await waitFor(() =>
      expect(document.querySelector(".react-flow__edge")).toBeNull()
    )
    await waitFor(() => expect(batches[0]?.items?.delete).toEqual([2]))
    // The line's delete goes in the same batch; the server's cascade has
    // already taken it with the card by then.
    expect(batches).toHaveLength(1)
    expect(sent(batches).delete).toEqual([20])
    expect(connectors).toEqual([])
  })

  it("forgets a new line to a card taken off before it was saved", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    fireEvent.click(await card("Ship"))
    await userEvent.click(
      await screen.findByRole("button", { name: "Connect to…" })
    )
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Design" })
    )
    await line("Line from “Ship” to “Design”")
    fireEvent.click(await card("Ship"))
    fireEvent.keyDown(node(await card("Ship")), { key: "Delete" })

    await waitFor(() => expect(batches).toHaveLength(1))
    expect(batches[0]).toEqual({ items: { delete: [3] } })
  })

  it("picks the Connector tool with C and joins two items by dragging", async () => {
    const { batches } = setup()
    // The view as it was left: not moved, not zoomed.
    storeViewport(3, { x: 0, y: 0, zoom: 1 })
    renderCanvasEditor()
    await card("Design")
    fireEvent.keyDown(pane(), { key: "c" })
    expect(screen.getByRole("button", { name: "Connector" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    expect(pane()).toHaveClass("canvas-connecting")
    const hint = screen.getByText(
      "Drag from one item to another to connect them. Esc to stop."
    )
    const drawer = hint.parentElement!
    // jsdom's pane starts at 0, 0 and the view is not moved: the screen
    // points are canvas points. Card 3 lies at 800, 40; card 1 at 0, 40.
    fireEvent.pointerDown(drawer, { button: 0, clientX: 850, clientY: 60 })
    fireEvent.pointerUp(drawer, { button: 0, clientX: 50, clientY: 60 })

    await line("Line from “Ship” to “Design”")
    await waitFor(() => expect(sent(batches).create).toHaveLength(1))
    expect(sent(batches).create[0].data).toMatchObject({
      source_side: null,
      target_side: null,
    })

    // A cancelled drag leaves no line behind, nor its preview.
    fireEvent.pointerDown(drawer, { button: 0, clientX: 850, clientY: 60 })
    expect(drawer.querySelector("svg line")).not.toBeNull()
    fireEvent.pointerCancel(drawer)
    expect(drawer.querySelector("svg line")).toBeNull()
    // A drag that does not end on another item makes nothing.
    fireEvent.pointerDown(drawer, { button: 0, clientX: 850, clientY: 60 })
    fireEvent.pointerUp(drawer, { button: 0, clientX: 1100, clientY: 700 })
    fireEvent.keyDown(pane(), { key: "Escape" })
    expect(screen.getByRole("button", { name: "Select" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    await new Promise((r) => setTimeout(r, 600))
    expect(sent(batches).create).toHaveLength(1)
  })

  it("closes a line's bar when a collapsed section hides its item", async () => {
    const { items } = setup()
    // "Design" lies in "Ideas".
    items[1] = { ...items[1], parent_id: 10, x: 40, y: 480 }
    renderCanvasEditor()
    fireEvent.click(await line("Line from “Design” to “Build”: then"))
    expect(await screen.findByText("1 line selected")).toBeInTheDocument()

    // Another tab collapsed it; back on this one, the canvas is read again.
    items[0] = {
      ...items[0],
      data: { name: "Ideas", collapsed: true },
    }
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })

    expect(await screen.findByText("1 item")).toBeInTheDocument()
    expect(screen.queryByText("1 line selected")).not.toBeInTheDocument()
  })
})
