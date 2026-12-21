/**
 * Shapes in the canvas editor (#223): drawn with the Shape tool (S), the
 * kind picked over the canvas, styled from the selection bar, and with
 * text edited in place. The resize handle and the look of the colors are
 * checked in a real browser (Playwright); the logic is in shapes.test.ts
 * and sync.test.ts.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CanvasChanges } from "@/features/canvas/api"
import { tokenStore } from "@/lib/auth/token-store"
import {
  canvasItem,
  canvasSection,
  renderCanvasEditor,
  stubCanvasEditor,
} from "@/test/canvas"
import { stubReactFlowGeometry } from "@/test/react-flow"
import { allowSlowBoardRenders, project, task } from "@/test/tasks"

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

const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!
const node = (element: HTMLElement) =>
  element.closest<HTMLElement>(".react-flow__node")!

/** A shape on the canvas, as GET /canvases/{id} returns it. */
function canvasShape(
  id: number,
  data: Record<string, unknown>,
  overrides: Parameters<typeof canvasItem>[2] = {}
) {
  return canvasItem(id, 0, {
    kind: "shape",
    task_id: null,
    width: 160,
    height: 100,
    data: {
      shape: "rectangle",
      fill: "blue",
      border: "default",
      text: "",
      ...data,
    },
    ...overrides,
  })
}

/** Every item create and update sent, all batches together. */
function sent(batches: CanvasChanges[]) {
  return {
    create: batches.flatMap((b) => b.items?.create ?? []),
    update: batches.flatMap((b) => b.items?.update ?? []),
  }
}

/** The Shape tool's layer over the canvas. */
const drawer = () =>
  screen
    .getByText(/Drag to draw, Shift for even sides/)
    .closest<HTMLElement>(".absolute.inset-0")!

/** Presses on the Shape tool's layer at one point and lets go at another. */
function drag(
  from: { x: number; y: number },
  to: { x: number; y: number },
  shiftKey = false
) {
  fireEvent.pointerDown(drawer(), {
    button: 0,
    clientX: from.x,
    clientY: from.y,
  })
  fireEvent.pointerMove(drawer(), { clientX: to.x, clientY: to.y })
  fireEvent.pointerUp(drawer(), { clientX: to.x, clientY: to.y, shiftKey })
}

function setup(items = [canvasItem(1, 1)]) {
  return stubCanvasEditor(3, {
    items,
    tasks: [task({ id: 1, title: "Design" })],
  })
}

describe("shapes on the canvas", () => {
  it("S and a click put a rectangle there, selected, and the tool goes", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })

    fireEvent.keyDown(pane(), { key: "s" })
    const tool = screen.getByRole("button", { name: "Shape" })
    expect(tool).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByRole("radio", { name: "Rectangle" })).toHaveAttribute(
      "aria-checked",
      "true"
    )
    drag({ x: 300, y: 300 }, { x: 302, y: 301 })

    const shape = await screen.findByRole("group", { name: "Rectangle" })
    expect(shape.querySelector(".canvas-shape")).toHaveAttribute(
      "data-fill",
      "blue"
    )
    expect(screen.getByText("1 shape selected")).toBeInTheDocument()
    expect(tool).toHaveAttribute("aria-pressed", "false")
    await waitFor(() =>
      expect(sent(batches).create).toEqual([
        expect.objectContaining({
          kind: "shape",
          width: 160,
          height: 100,
          data: {
            shape: "rectangle",
            fill: "blue",
            border: "default",
            text: "",
          },
        }),
      ])
    )
  })

  it("draws the kind picked by a drag, and keeps the kind for the next one", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })

    await userEvent.click(screen.getByRole("button", { name: "Shape" }))
    fireEvent.click(screen.getByRole("radio", { name: "Ellipse" }))
    drag({ x: 400, y: 300 }, { x: 280, y: 360 })
    expect(
      await screen.findByRole("group", { name: "Ellipse" })
    ).toBeInTheDocument()
    // Shift draws a circle as big as the longer side.
    fireEvent.keyDown(pane(), { key: "s" })
    expect(screen.getByRole("radio", { name: "Ellipse" })).toHaveAttribute(
      "aria-checked",
      "true"
    )
    drag({ x: 600, y: 300 }, { x: 680, y: 330 }, true)

    await waitFor(() => expect(sent(batches).create).toHaveLength(2))
    const [first, second] = sent(batches).create
    expect(first.kind).toBe("shape")
    expect(first.data).toMatchObject({ shape: "ellipse" })
    // Canvas units: the screen's pixels at the view's zoom.
    const scale = first.width / 120
    expect(first.height).toBeCloseTo(60 * scale, 0)
    // Drawn from right to left: it starts where the pointer let go.
    expect(second.width).toBeCloseTo(80 * scale, 0)
    expect(second.height).toBe(second.width)
    // Whole pixels: within one of the exact value.
    expect(Math.abs(second.x - first.x - 320 * scale)).toBeLessThanOrEqual(1)
  })

  it("clears the selection as the tool is picked, so its bar never covers the kinds", async () => {
    setup([canvasItem(1, 1), canvasShape(2, { text: "Start" }, { x: 600 })])
    renderCanvasEditor()

    fireEvent.click(
      node(await screen.findByRole("group", { name: "Rectangle: Start" }))
    )
    expect(await screen.findByText("1 shape selected")).toBeInTheDocument()
    fireEvent.keyDown(pane(), { key: "s" })
    expect(screen.queryByText("1 shape selected")).not.toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "Ellipse" })).toBeInTheDocument()

    // The Section tool too: its hint lies in the same place.
    fireEvent.click(node(screen.getByRole("article", { name: "Design" })))
    expect(await screen.findByText("1 card selected")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Section" }))
    expect(screen.queryByText("1 card selected")).not.toBeInTheDocument()
  })

  it("shows the frame being drawn with even sides while Shift is held", async () => {
    setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(pane(), { key: "s" })

    fireEvent.pointerDown(drawer(), { button: 0, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(drawer(), { clientX: 380, clientY: 330 })
    const frame = screen.getByTestId("drawn-frame")
    expect(frame.style.width).toBe("80px")
    expect(frame.style.height).toBe("30px")
    fireEvent.pointerMove(drawer(), {
      clientX: 380,
      clientY: 330,
      shiftKey: true,
    })
    expect(frame.style.height).toBe("80px")
  })

  it("draws nothing on a press beside the kinds", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(pane(), { key: "s" })

    const hint = screen.getByText(/Drag to draw, Shift for even sides/)
    fireEvent.pointerDown(hint.parentElement!, { button: 0 })
    fireEvent.pointerUp(hint.parentElement!, {})

    expect(screen.getByRole("button", { name: "Shape" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    expect(batches).toEqual([])
  })

  it("picks a kind with the arrow keys, and Escape on the kinds puts the tool away", async () => {
    setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(pane(), { key: "s" })

    const rectangle = screen.getByRole("radio", { name: "Rectangle" })
    expect(rectangle).toHaveAttribute("tabindex", "0")
    expect(screen.getByRole("radio", { name: "Ellipse" })).toHaveAttribute(
      "tabindex",
      "-1"
    )
    rectangle.focus()
    await userEvent.keyboard("{ArrowRight}{ArrowRight}")
    const ellipse = screen.getByRole("radio", { name: "Ellipse" })
    expect(ellipse).toHaveAttribute("aria-checked", "true")
    expect(ellipse).toHaveFocus()
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}")
    expect(screen.getByRole("radio", { name: "Diamond" })).toHaveFocus()

    await userEvent.keyboard("{Escape}")
    expect(screen.getByRole("button", { name: "Shape" })).toHaveAttribute(
      "aria-pressed",
      "false"
    )
    expect(pane()).toHaveFocus()
  })

  it("puts one in the middle of the view with Enter, never under 24", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })

    fireEvent.keyDown(pane(), { key: "s" })
    fireEvent.keyDown(pane(), { key: "Enter" })
    expect(
      await screen.findByRole("group", { name: "Rectangle" })
    ).toBeInTheDocument()

    fireEvent.keyDown(pane(), { key: "s" })
    drag({ x: 300, y: 300 }, { x: 300, y: 340 })

    await waitFor(() => expect(sent(batches).create).toHaveLength(2))
    expect(sent(batches).create[0]).toMatchObject({ width: 160, height: 100 })
    // A drag with no width still makes a shape that can be picked up.
    expect(sent(batches).create[1].width).toBe(24)
    expect(sent(batches).create[1].height).toBeGreaterThan(24)
  })

  it("puts a shape drawn in a section in it, a project section too", async () => {
    const { items } = stubCanvasEditor(3, {
      items: [
        canvasSection(10, "Backend", {
          project_id: 7,
          x: 0,
          y: 0,
          width: 900,
          height: 600,
        }),
      ],
      tasks: [],
      projects: [project({ id: 7, name: "Backend" })],
    })
    renderCanvasEditor()
    await screen.findByRole("region", { name: /Backend/ })

    fireEvent.keyDown(pane(), { key: "s" })
    drag({ x: 100, y: 120 }, { x: 260, y: 220 })

    await waitFor(() =>
      expect(items.find((i) => i.kind === "shape")?.parent_id).toBe(10)
    )
    expect(
      await screen.findByText(
        "Added a rectangle in the section “Backend”. Press Enter to write in it."
      )
    ).toBeInTheDocument()
  })

  it("changes the kind, fill and border from the bar", async () => {
    const { batches } = setup([canvasShape(2, { text: "Start" })])
    renderCanvasEditor()

    fireEvent.click(
      node(await screen.findByRole("group", { name: "Rectangle: Start" }))
    )
    expect(await screen.findByText("1 shape selected")).toBeInTheDocument()
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Shape" }),
      "Diamond"
    )
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Fill" }),
      "No fill"
    )
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Border" }),
      "Red"
    )

    await waitFor(() =>
      expect(sent(batches).update.at(-1)).toEqual(
        expect.objectContaining({
          id: 2,
          data: {
            shape: "diamond",
            fill: "none",
            border: "red",
            text: "Start",
          },
        })
      )
    )
    const shape = screen.getByRole("group", { name: "Diamond: Start" })
    const box = shape.querySelector(".canvas-shape")!
    expect(box).toHaveAttribute("data-fill", "none")
    expect(box).toHaveAttribute("data-border", "red")
    expect(shape.querySelector("polygon")).toBeInTheDocument()
    // A restyle never changes the size the user gave the shape.
    expect(
      sent(batches).update.some((u) => "width" in u || "height" in u)
    ).toBe(false)
  })

  it("sets a shape's width and height in the bar, never under 24", async () => {
    const { batches } = setup([canvasShape(2, { text: "Start" })])
    renderCanvasEditor()

    fireEvent.click(
      node(await screen.findByRole("group", { name: "Rectangle: Start" }))
    )
    const width = await screen.findByRole("spinbutton", { name: "Width" })
    const height = screen.getByRole("spinbutton", { name: "Height" })
    expect(width).toHaveValue(160)
    expect(height).toHaveValue(100)
    await userEvent.clear(width)
    await userEvent.type(width, "300{Enter}")
    await userEvent.clear(height)
    await userEvent.type(height, "5{Enter}")
    expect(height).toHaveValue(24)

    await waitFor(() =>
      expect(sent(batches).update.at(-1)).toEqual(
        expect.objectContaining({ id: 2, width: 300, height: 24 })
      )
    )
  })

  it("puts a new card over the shapes, not under a filled one", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [canvasItem(1, 1, { z: 2 }), canvasShape(2, {}, { z: 9 })],
      tasks: [
        task({ id: 1, title: "Design" }),
        task({ id: 5, title: "Write the brief" }),
      ],
    })
    renderCanvasEditor()

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Add to canvas: Write the brief",
      })
    )

    await waitFor(() =>
      expect(sent(batches).create).toEqual([
        expect.objectContaining({ kind: "task", task_id: 5, z: 10 }),
      ])
    )
  })

  it("edits a shape's text on a double click; an empty shape stays", async () => {
    const { batches, items } = setup([
      canvasShape(2, { shape: "ellipse", text: "" }),
    ])
    renderCanvasEditor()
    const shape = await screen.findByRole("group", { name: "Ellipse" })

    fireEvent.doubleClick(node(shape))
    const field = await screen.findByRole("textbox", {
      name: "Text of the ellipse",
    })
    expect(field).toHaveFocus()
    // A long text scrolls while typed, so the caret stays in view.
    expect(screen.getByTestId("shape-text")).toHaveClass("overflow-auto")
    await userEvent.type(field, "Start{Enter}here")
    fireEvent.keyDown(field, { key: "Escape" })

    await waitFor(() =>
      expect(sent(batches).update).toContainEqual({
        id: 2,
        data: {
          shape: "ellipse",
          fill: "blue",
          border: "default",
          text: "Start\nhere",
        },
      })
    )
    expect(
      screen.getByRole("group", { name: "Ellipse: Start" })
    ).toHaveTextContent("Start here")
    expect(screen.getByTestId("shape-text")).toHaveClass("overflow-hidden")

    // Emptied again, it stays on the canvas.
    fireEvent.click(node(screen.getByRole("group", { name: "Ellipse: Start" })))
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }))
    const again = await screen.findByRole("textbox", {
      name: "Text of the ellipse",
    })
    await userEvent.clear(again)
    act(() => again.blur())
    expect(
      await screen.findByRole("group", { name: "Ellipse" })
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(items.find((i) => i.id === 2)?.data).toMatchObject({ text: "" })
    )
  })

  it("names a shape in Connect to and when it is removed", async () => {
    setup([
      canvasItem(1, 1),
      canvasShape(2, { shape: "diamond", text: "Ready?" }, { x: 600 }),
    ])
    renderCanvasEditor()

    fireEvent.click(
      node(await screen.findByRole("article", { name: "Design" }))
    )
    await userEvent.click(
      await screen.findByRole("button", { name: "Connect to…" })
    )
    expect(
      await screen.findByRole("menuitem", { name: "Diamond: Ready?" })
    ).toBeInTheDocument()
    await userEvent.keyboard("{Escape}")

    fireEvent.click(
      node(screen.getByRole("group", { name: "Diamond: Ready?" }))
    )
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove from canvas" })
    )
    expect(
      await screen.findByText("Removed the diamond “Ready?” from the canvas.")
    ).toBeInTheDocument()
  })
})
