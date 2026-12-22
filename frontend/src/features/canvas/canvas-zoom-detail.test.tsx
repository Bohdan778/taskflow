/**
 * Less detail far out (#228): below 50 % the pane says so and the cards
 * leave out what nobody can read there, below 25 % also their words. The
 * CSS that acts on it is in canvas-editor.css; a real browser measures the
 * effect (e2e/canvas-perf.perf.ts).
 */
import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { detailAt, dotGap } from "@/features/canvas/zoom-detail"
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

const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!

function openAt(zoom: number) {
  localStorage.setItem(
    "taskflow.canvas-viewport.3",
    JSON.stringify({ x: 0, y: 0, zoom })
  )
  stubCanvasEditor(3, {
    items: [canvasItem(1, 1, { x: 40, y: 40 })],
    tasks: [task({ id: 1, title: "Design" })],
  })
  renderCanvasEditor()
  return screen.findByRole("article", { name: "Design" })
}

describe("detailAt", () => {
  it("is full from 50 %, far below it and farthest below 25 %", () => {
    expect(detailAt(1)).toBe("full")
    expect(detailAt(0.5)).toBe("full")
    expect(detailAt(0.49)).toBe("far")
    expect(detailAt(0.25)).toBe("far")
    expect(detailAt(0.24)).toBe("farthest")
    expect(detailAt(0.1)).toBe("farthest")
  })
})

describe("dotGap", () => {
  it("spreads the dots far out, so they stay some pixels apart on screen", () => {
    expect(dotGap("full")).toBe(20)
    expect(dotGap("far")).toBe(40)
    expect(dotGap("farthest")).toBe(120)
    // On screen: at 10 % the dots lie 12 px apart, not 2.
    expect(dotGap(detailAt(0.1)) * 0.1).toBeGreaterThanOrEqual(10)
  })
})

describe("the pane's detail", () => {
  it("is not marked at 100 %", async () => {
    await openAt(1)
    expect(pane()).not.toHaveAttribute("data-detail")
  })

  it("is far at 40 % and farthest at 20 %; the card keeps its name", async () => {
    const card = await openAt(0.4)
    expect(pane()).toHaveAttribute("data-detail", "far")
    // Only drawn lighter: the card's buttons are still there for the
    // keyboard and screen readers.
    expect(
      screen.getByRole("button", { name: "Open details: Design" })
    ).toBeInTheDocument()
    expect(card).toBeInTheDocument()
  })

  it("follows the zoom: back to full when zoomed in again", async () => {
    await openAt(0.2)
    expect(pane()).toHaveAttribute("data-detail", "farthest")
    await userEvent.click(
      screen.getByRole("button", { name: "Zoom 20%, reset to 100%" })
    )
    await vi.waitFor(() => expect(pane()).not.toHaveAttribute("data-detail"))
  })
})
