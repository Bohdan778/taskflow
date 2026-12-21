/**
 * Pencil and eraser in the canvas editor (#224): strokes drawn with the
 * Pen tool (P) in the thickness and color picked over the canvas, erased
 * whole with the Eraser (E), restyled from the selection bar. The look of
 * the strokes is checked in a real browser (Playwright); the geometry is in
 * drawings.test.ts and the saving in sync.test.ts.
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
const node = (element: HTMLElement) =>
  element.closest<HTMLElement>(".react-flow__node")!

type At = { x: number; y: number }

/** Every item change sent, all batches together. */
function sent(batches: CanvasChanges[]) {
  return {
    create: batches.flatMap((b) => b.items?.create ?? []),
    update: batches.flatMap((b) => b.items?.update ?? []),
    delete: batches.flatMap((b) => b.items?.delete ?? []),
  }
}

/** Presses on a tool's layer, moves through the points and lets go at the last. */
function stroke(layer: HTMLElement, points: At[], shiftKey = false) {
  const [first, ...rest] = points
  fireEvent.pointerDown(layer, {
    button: 0,
    clientX: first.x,
    clientY: first.y,
    shiftKey,
  })
  for (const p of rest) {
    fireEvent.pointerMove(layer, { clientX: p.x, clientY: p.y, shiftKey })
  }
  const last = points.at(-1)!
  fireEvent.pointerUp(layer, { clientX: last.x, clientY: last.y, shiftKey })
}

const pen = () => screen.getByTestId("pen-layer")
const eraser = () => screen.getByTestId("eraser-layer")

/** A wavy line from (300, 300) to the right. */
const WAVE: At[] = Array.from({ length: 40 }, (_, i) => ({
  x: 300 + i * 5,
  y: 300 + (i % 2 === 0 ? 0 : 12),
}))

function setup(items = [canvasItem(1, 1)]) {
  return stubCanvasEditor(3, {
    items,
    tasks: [task({ id: 1, title: "Design" })],
  })
}

describe("the pen", () => {
  it("P and a drag draw a stroke; the pen stays on with the thickness and color picked", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })

    fireEvent.keyDown(pane(), { key: "p" })
    const tool = screen.getByRole("button", { name: "Pen" })
    expect(tool).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByRole("button", { name: "Medium" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    stroke(pen(), WAVE)

    expect(await screen.findByText("Drew a medium line.")).toBeInTheDocument()
    expect(tool).toHaveAttribute("aria-pressed", "true")

    fireEvent.click(screen.getByRole("button", { name: "Thick" }))
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Pen color" }),
      "Red"
    )
    stroke(
      pen(),
      WAVE.map((p) => ({ x: p.x, y: p.y + 200 }))
    )

    await waitFor(() => expect(sent(batches).create).toHaveLength(2))
    const [first, second] = sent(batches).create
    expect(first).toMatchObject({
      kind: "drawing",
      data: { size: "m", color: "default" },
    })
    expect(second).toMatchObject({
      kind: "drawing",
      data: { size: "l", color: "red" },
    })
    // Every point lies within the item's box, one decimal each.
    for (const made of [first, second]) {
      if (made.kind !== "drawing") throw new Error("not a drawing")
      const points = made.data.points
      // The zigzag's corners are kept.
      expect(points.length).toBeGreaterThan(10)
      for (const [x, y] of points) {
        expect(x).toBeGreaterThanOrEqual(0)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThanOrEqual(made.width)
        expect(y).toBeLessThanOrEqual(made.height)
        expect(Math.round(x * 10)).toBeCloseTo(x * 10, 6)
      }
    }
    expect(
      await screen.findAllByRole("group", { name: /^Drawing/ })
    ).toHaveLength(2)
  })

  it("draws a straight line with Shift", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })

    fireEvent.keyDown(pane(), { key: "p" })
    stroke(pen(), WAVE, true)

    await waitFor(() => expect(sent(batches).create).toHaveLength(1))
    const made = sent(batches).create[0]
    if (made.kind !== "drawing") throw new Error("not a drawing")
    expect(made.data.points).toHaveLength(2)
  })

  it("puts a stroke drawn in a section in it", async () => {
    const { items } = stubCanvasEditor(3, {
      items: [
        canvasSection(10, "Ideas", { x: 0, y: 0, width: 900, height: 600 }),
      ],
      tasks: [],
    })
    renderCanvasEditor()
    await screen.findByRole("region", { name: /Ideas/ })

    fireEvent.keyDown(pane(), { key: "p" })
    stroke(pen(), [
      { x: 100, y: 120 },
      { x: 260, y: 220 },
    ])

    await waitFor(() =>
      expect(items.find((i) => i.kind === "drawing")?.parent_id).toBe(10)
    )
    expect(
      await screen.findByText("Drew a medium line in the section “Ideas”.")
    ).toBeInTheDocument()
  })
})

describe("the eraser", () => {
  it("E and a drag across a stroke erase it whole and leave the card", async () => {
    const { batches, items } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(pane(), { key: "p" })
    stroke(pen(), WAVE)
    await waitFor(() =>
      expect(items.some((i) => i.kind === "drawing")).toBe(true)
    )
    const saved = items.find((i) => i.kind === "drawing")!

    fireEvent.keyDown(pane(), { key: "e" })
    expect(screen.getByRole("button", { name: "Eraser" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    // Across the middle of the wave, from above it to below.
    stroke(eraser(), [
      { x: 400, y: 200 },
      { x: 402, y: 400 },
    ])

    expect(await screen.findByText("Erased a drawing.")).toBeInTheDocument()
    expect(screen.queryByRole("group", { name: /^Drawing/ })).toBeNull()
    expect(screen.getByRole("article", { name: "Design" })).toBeInTheDocument()
    await waitFor(() => expect(sent(batches).delete).toEqual([saved.id]))
  })

  it("erases a stroke touched on the last move before a quick release", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(pane(), { key: "p" })
    stroke(pen(), WAVE)
    await waitFor(() => expect(sent(batches).create).toHaveLength(1))

    fireEvent.keyDown(pane(), { key: "e" })
    fireEvent.pointerDown(eraser(), { button: 0, clientX: 400, clientY: 200 })
    // The move that touches the stroke and the release come in one go,
    // before React draws again, as a quick flick does in a browser.
    act(() => {
      fireEvent.pointerMove(eraser(), { clientX: 402, clientY: 400 })
      fireEvent.pointerUp(eraser(), { clientX: 402, clientY: 400 })
    })

    expect(await screen.findByText("Erased a drawing.")).toBeInTheDocument()
    expect(screen.queryByRole("group", { name: /^Drawing/ })).toBeNull()
  })

  it("forgets the strokes touched when the tool changes mid-press", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(pane(), { key: "p" })
    stroke(pen(), WAVE)
    await waitFor(() => expect(sent(batches).create).toHaveLength(1))

    fireEvent.keyDown(pane(), { key: "e" })
    fireEvent.pointerDown(eraser(), { button: 0, clientX: 400, clientY: 200 })
    fireEvent.pointerMove(eraser(), { clientX: 402, clientY: 400 })
    fireEvent.keyDown(pane(), { key: "Escape" })
    // The next press of the eraser, far from the stroke, takes nothing.
    fireEvent.keyDown(pane(), { key: "e" })
    stroke(eraser(), [{ x: 900, y: 600 }])

    const drawing = screen.getByRole("group", { name: /^Drawing/ })
    expect(drawing.querySelector("svg")).not.toHaveClass("opacity-30")
    expect(sent(batches).delete).toEqual([])
  })

  it("erases nothing where it touched no stroke", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })
    fireEvent.keyDown(pane(), { key: "p" })
    stroke(pen(), WAVE)
    await waitFor(() => expect(sent(batches).create).toHaveLength(1))

    fireEvent.keyDown(pane(), { key: "e" })
    stroke(eraser(), [
      { x: 900, y: 600 },
      { x: 950, y: 650 },
    ])

    expect(screen.getByRole("group", { name: /^Drawing/ })).toBeInTheDocument()
    expect(sent(batches).delete).toEqual([])
  })
})

describe("a selected stroke", () => {
  it("changes its thickness and color from the bar, its points as they were", async () => {
    const points = [
      [3, 3],
      [53, 63.3],
    ]
    const { batches } = setup([
      canvasItem(2, 0, {
        kind: "drawing",
        task_id: null,
        width: 56,
        height: 67,
        data: { points, size: "m", color: "default" },
      }),
    ])
    renderCanvasEditor()

    fireEvent.click(
      node(await screen.findByRole("group", { name: "Drawing, medium" }))
    )
    expect(await screen.findByText("1 drawing selected")).toBeInTheDocument()
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Thickness" }),
      "Thin"
    )
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Color" }),
      "Blue"
    )

    await waitFor(() =>
      expect(sent(batches).update.at(-1)).toEqual({
        id: 2,
        data: { points, size: "s", color: "blue" },
      })
    )
  })
})

describe("a stroke from the server", () => {
  const points = [
    [3, 3],
    [53, 63.3],
  ]
  const saved = () =>
    canvasItem(2, 0, {
      kind: "drawing",
      task_id: null,
      width: 56,
      height: 67,
      data: { points, size: "m", color: "red" },
    })

  it("is picked and removed with Delete", async () => {
    const { batches } = setup([canvasItem(1, 1), saved()])
    renderCanvasEditor()

    fireEvent.click(
      node(await screen.findByRole("group", { name: "Drawing, medium" }))
    )
    expect(await screen.findByText("1 drawing selected")).toBeInTheDocument()
    fireEvent.keyDown(pane(), { key: "Delete" })

    expect(
      await screen.findByText("Removed a drawing from the canvas.")
    ).toBeInTheDocument()
    expect(screen.queryByRole("group", { name: /^Drawing/ })).toBeNull()
    expect(screen.getByRole("article", { name: "Design" })).toBeInTheDocument()
    await waitFor(() => expect(sent(batches).delete).toEqual([2]))
  })

  it("keeps its points and look when it is moved with the keyboard", async () => {
    const { batches } = setup([saved()])
    renderCanvasEditor()

    const drawing = node(
      await screen.findByRole("group", { name: "Drawing, medium" })
    )
    fireEvent.click(drawing)
    drawing.focus()
    fireEvent.keyDown(drawing, { key: "ArrowRight" })

    await waitFor(() => expect(sent(batches).update).toHaveLength(1))
    const [move] = sent(batches).update
    expect(move).toMatchObject({ id: 2 })
    expect(move.x).toBeGreaterThan(0)
    expect(move.data).toBeUndefined()
    expect(
      screen
        .getByRole("group", { name: "Drawing, medium" })
        .querySelector("[data-testid=drawing]")
    ).toHaveAttribute("data-color", "red")
  })
})
