/**
 * Space + the left button in the canvas editor (#408): while Space is
 * held a hand lies over every tool, the left button goes on to React
 * Flow's pane, and nothing is drawn, placed, selected or moved. The pan
 * itself is checked in a real browser (Playwright, e2e/canvas.e2e.ts); how
 * the key and the press are followed is in space-pan.test.ts.
 */
import { act, fireEvent, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { tokenStore } from "@/lib/auth/token-store"
import { canvasItem, renderCanvasEditor, stubCanvasEditor } from "@/test/canvas"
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

const editor = () => document.querySelector<HTMLElement>(".canvas-editor")!
const hand = () => screen.queryByTestId("hand-layer")
const space = (type: "keyDown" | "keyUp", target: Element = editor()) =>
  fireEvent[type](target, { key: " ", code: "Space" })

/** A left drag on an element, pointer and mouse events as a browser sends them. */
function drag(element: Element) {
  fireEvent.pointerDown(element, {
    button: 0,
    buttons: 1,
    clientX: 300,
    clientY: 300,
  })
  fireEvent.mouseDown(element, {
    view: window,
    button: 0,
    buttons: 1,
    clientX: 300,
    clientY: 300,
  })
  for (let step = 1; step <= 5; step++) {
    const at = { clientX: 300 + step * 20, clientY: 300 + step * 10 }
    fireEvent.pointerMove(element, { buttons: 1, ...at })
    fireEvent.mouseMove(element, { view: window, buttons: 1, ...at })
  }
  fireEvent.pointerUp(element, { button: 0, clientX: 400, clientY: 350 })
  fireEvent.mouseUp(element, {
    view: window,
    button: 0,
    clientX: 400,
    clientY: 350,
  })
}

const TOOLS = [
  ["Select", "v"],
  ["Section", "f"],
  ["Shape", "s"],
  ["Pen", "p"],
  ["Eraser", "e"],
  ["Connector", "c"],
  ["Task", "k"],
  ["Note", "n"],
  ["Text", "t"],
] as const

describe("Space + the left button", () => {
  it.each(TOOLS)(
    "%s: a hand over the canvas passes the drag on to the pane; the tool comes back as it was",
    async (name, key) => {
      const { batches } = stubCanvasEditor(3, {
        items: [canvasItem(1, 1)],
        tasks: [task({ id: 1, title: "Design" })],
      })
      renderCanvasEditor()
      await screen.findByRole("article", { name: "Design" })
      fireEvent.keyDown(editor(), { key })
      const tool = screen.getByRole("button", { name })
      expect(tool).toHaveAttribute("aria-pressed", "true")
      const layerBefore = document.querySelector("[data-tool-layer]")
      expect(hand()).toBeNull()

      space("keyDown")
      const layer = hand()
      expect(layer).not.toBeNull()
      expect(layer).toHaveClass("cursor-grab")
      const pane = document.querySelector<HTMLElement>(".react-flow__pane")!
      const passed: MouseEvent[] = []
      pane.addEventListener("mousedown", (event) => passed.push(event))

      fireEvent.pointerDown(layer!, { button: 0, buttons: 1 })
      fireEvent.mouseDown(layer!, { view: window, button: 0, buttons: 1 })
      expect(layer).toHaveClass("cursor-grabbing")
      expect(passed.map((e) => e.button)).toEqual([1])
      fireEvent.mouseUp(layer!, { view: window, button: 0 })
      fireEvent.pointerUp(layer!, { button: 0 })
      expect(layer).toHaveClass("cursor-grab")
      drag(layer!)

      space("keyUp")
      expect(hand()).toBeNull()
      expect(tool).toHaveAttribute("aria-pressed", "true")
      expect(document.querySelector("[data-tool-layer]") !== null).toBe(
        layerBefore !== null
      )
      // Nothing drawn, placed, moved or selected: no Quick Create field,
      // no selection bar, no batch.
      expect(screen.queryByText(/selected$/)).toBeNull()
      expect(screen.queryByRole("textbox")).toBeNull()
      await act(() => new Promise((r) => setTimeout(r, 50)))
      expect(batches).toEqual([])
    }
  )

  it("lets go when Space comes up mid-drag: the drag ends and nothing is drawn", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [canvasItem(1, 1)],
      tasks: [task({ id: 1, title: "Design" })],
    })
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(editor(), { key: "p" })
    space("keyDown")
    const ups: MouseEvent[] = []
    const onUp = (event: MouseEvent) => ups.push(event)
    window.addEventListener("mouseup", onUp, true)
    fireEvent.pointerDown(hand()!, { button: 0, buttons: 1 })
    fireEvent.mouseDown(hand()!, { view: window, button: 0, buttons: 1 })

    space("keyUp")
    expect(hand()).toBeNull()
    // d3-zoom's drag is ended on the window.
    expect(ups).toHaveLength(1)
    window.removeEventListener("mouseup", onUp, true)
    // The rest of the press lands on the pen's layer, which starts on a
    // press only.
    const pen = screen.getByTestId("pen-layer")
    fireEvent.pointerMove(pen, { buttons: 1, clientX: 420, clientY: 360 })
    fireEvent.pointerUp(pen, { button: 0, clientX: 440, clientY: 370 })
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(batches).toEqual([])
    expect(screen.queryByText(/Drew a/)).toBeNull()
  })

  it("Space on a focused card still selects it, with the hand while it is held", async () => {
    stubCanvasEditor(3, {
      items: [canvasItem(1, 1)],
      tasks: [task({ id: 1, title: "Design" })],
    })
    renderCanvasEditor()
    const node = (
      await screen.findByRole("article", { name: "Design" })
    ).closest<HTMLElement>(".react-flow__node")!
    node.focus()

    space("keyDown", node)
    expect(await screen.findByText("1 card selected")).toBeInTheDocument()
    expect(hand()).not.toBeNull()
    space("keyUp", node)
    expect(hand()).toBeNull()
    expect(screen.getByText("1 card selected")).toBeInTheDocument()
  })

  it("brings no hand while a text field has the focus: Space types there", async () => {
    stubCanvasEditor(3, {
      items: [canvasItem(1, 1)],
      tasks: [task({ id: 1, title: "Design" })],
    })
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    // Task tool, a click: the Quick Create field opens with the focus.
    fireEvent.keyDown(editor(), { key: "k" })
    fireEvent.pointerDown(document.querySelector("[data-tool-layer]")!, {
      button: 0,
      clientX: 300,
      clientY: 300,
    })
    const field = await screen.findByRole("textbox")
    const down = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    })
    field.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    expect(hand()).toBeNull()
  })
})
