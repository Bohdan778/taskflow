/**
 * The wheel and the middle button under every tool of the canvas editor
 * (#356): each tool's layer passes them on to React Flow's pane, which
 * pans and zooms. The pan and the zoom themselves are checked in a real
 * browser (Playwright, e2e/canvas.e2e.ts); how the events are passed on is
 * in view-gestures.test.ts.
 */
import { fireEvent, screen } from "@testing-library/react"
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

const TOOLS = [
  ["Section", "f"],
  ["Shape", "s"],
  ["Pen", "p"],
  ["Eraser", "e"],
  ["Connector", "c"],
  ["Task", "k"],
  ["Note", "n"],
  ["Text", "t"],
] as const

describe("the wheel and the middle button under a tool", () => {
  it.each(TOOLS)(
    "%s: its layer passes them on to the pane",
    async (_name, key) => {
      stubCanvasEditor(3, {
        items: [canvasItem(1, 1)],
        tasks: [task({ id: 1, title: "Design" })],
      })
      renderCanvasEditor()
      await screen.findByRole("article", { name: "Design" })

      fireEvent.keyDown(editor(), { key })
      const layer = document.querySelector<HTMLElement>("[data-tool-layer]")
      expect(layer).not.toBeNull()
      const pane = document.querySelector<HTMLElement>(".react-flow__pane")!
      const got: Event[] = []
      pane.addEventListener("wheel", (event) => got.push(event))
      pane.addEventListener("mousedown", (event) => got.push(event))

      const wheel = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: 60,
        ctrlKey: true,
      })
      layer!.dispatchEvent(wheel)
      fireEvent.mouseDown(layer!, { button: 1, buttons: 4 })

      expect(got.map((event) => event.type)).toEqual(["wheel", "mousedown"])
      expect((got[0] as WheelEvent).deltaY).toBe(60)
      expect(wheel.defaultPrevented).toBe(true)
    }
  )
})

describe("a canvas opened empty", () => {
  it("keeps its view when the first item comes", async () => {
    stubCanvasEditor(3, { items: [], tasks: [] })
    renderCanvasEditor()
    await screen.findByText(/This canvas is empty/)
    const viewport = document.querySelector(".react-flow__viewport")!
    const before = viewport.getAttribute("style")

    fireEvent.keyDown(editor(), { key: "n" })
    const layer = document.querySelector<HTMLElement>("[data-tool-layer]")!
    fireEvent.pointerDown(layer, { button: 0, clientX: 900, clientY: 700 })
    expect(await screen.findByRole("note")).toBeInTheDocument()
    // React Flow would fit the view to the note once it is measured.
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(viewport.getAttribute("style")).toBe(before)
  })
})
