/**
 * The canvas for the keyboard and screen readers (#226, spec 6.10): the
 * Outline, Tab in reading order, the arrows panning the view, a section's
 * size without dragging, and announcements said again when repeated. The
 * order itself is in outline.test.ts; a real browser checks it too.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CanvasChanges } from "@/features/canvas/api"
import { readViewport, storeViewport } from "@/features/canvas/viewport"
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
 * "Ideas" (id 10) at the top left holds the cards of tasks 1 and 2; the
 * card of task 3 lies to its right; "Later" (id 11), collapsed, below
 * holds the card of task 4. A line goes from card 1 to card 3.
 */
function setup() {
  const stub = stubCanvasEditor(3, {
    items: [
      canvasItem(3, 3, { x: 700, y: 20 }),
      canvasItem(2, 2, { parent_id: 10, x: 320, y: 80 }),
      canvasSection(10, "Ideas", { width: 600, height: 300 }),
      canvasItem(1, 1, { parent_id: 10, x: 40, y: 80 }),
      canvasSection(11, "Later", {
        y: 400,
        width: 600,
        height: 300,
        data: { name: "Later", collapsed: true },
      }),
      canvasItem(4, 4, { parent_id: 11, x: 40, y: 480 }),
    ],
    connectors: [canvasConnector(20, 1, 3)],
    tasks: [
      task({ id: 1, title: "Design" }),
      task({ id: 2, title: "Build", status: "in_progress" }),
      task({ id: 3, title: "Ship" }),
      task({ id: 4, title: "Retro" }),
    ],
  })
  return stub
}

const card = (name: string) => screen.findByRole("article", { name })
const node = (element: HTMLElement) =>
  element.closest<HTMLElement>(".react-flow__node")!
const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!
const nodeOf = async (name: string) => node(await card(name))
const sectionNode = async (name: string) =>
  node(await screen.findByRole("region", { name: `Section: ${name}` }))

/** Presses Tab until the focus is in `element`, at most 10 times. */
async function tabInto(element: HTMLElement) {
  for (let i = 0; i < 10 && !element.contains(document.activeElement); i++) {
    await userEvent.tab()
  }
  expect(element.contains(document.activeElement)).toBe(true)
}

/** Every item change sent, all batches together. */
const updates = (batches: CanvasChanges[]) =>
  batches.flatMap((b) => b.items?.update ?? [])

async function openOutline() {
  await userEvent.click(await screen.findByRole("button", { name: "Outline" }))
  return screen.findByRole("navigation", { name: "Canvas outline" })
}

describe("canvas Outline", () => {
  it("lists the sections with what they hold, then the rest and the lines", async () => {
    setup()
    renderCanvasEditor()
    await card("Design")
    const outline = await openOutline()
    expect(
      screen.getByRole("button", { name: "Outline", pressed: true })
    ).toBeInTheDocument()
    const names = within(outline)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"))
    expect(names).toEqual([
      "Section: Ideas",
      "Task: Design, To do",
      "Task: Build, In progress",
      "Task: Ship, To do",
      "Section: Later, Collapsed",
      "Task: Retro, To do",
      "Line: “Design” to “Ship”",
    ])
    // What a section holds is a list inside its entry.
    const ideas = within(outline)
      .getByRole("button", { name: "Section: Ideas" })
      .closest("li")!
    expect(
      within(ideas)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label"))
    ).toEqual([
      "Section: Ideas",
      "Task: Design, To do",
      "Task: Build, In progress",
    ])
  })

  it("selects and focuses the item clicked in the Outline", async () => {
    setup()
    renderCanvasEditor()
    const outline = await openOutline()
    await userEvent.click(
      within(outline).getByRole("button", { name: "Task: Ship, To do" })
    )
    expect(await screen.findByText("1 card selected")).toBeInTheDocument()
    const ship = await nodeOf("Ship")
    await waitFor(() => expect(ship).toHaveFocus())
  })

  it("opens a collapsed section for an item it hides", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    const outline = await openOutline()
    expect(screen.queryByRole("article", { name: "Retro" })).toBeNull()
    await userEvent.click(
      within(outline).getByRole("button", { name: "Task: Retro, To do" })
    )
    const retro = await nodeOf("Retro")
    await waitFor(() => expect(retro).toHaveFocus())
    await waitFor(() =>
      expect(updates(batches)).toContainEqual(
        expect.objectContaining({
          id: 11,
          data: { name: "Later", collapsed: false },
        })
      )
    )
    expect(
      screen
        .getAllByRole("status")
        .some((s) => s.textContent === "Expanded the section “Later”.")
    ).toBe(true)
  })

  it("finds items by their words", async () => {
    setup()
    renderCanvasEditor()
    const outline = await openOutline()
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Find on the canvas" }),
      "build"
    )
    expect(
      within(outline)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label"))
    ).toEqual(["Section: Ideas", "Task: Build, In progress"])
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Find on the canvas" }),
      "zzz"
    )
    expect(within(outline).getByText("Nothing matches.")).toBeInTheDocument()
  })

  it("takes the focus when opened, says how many match", async () => {
    setup()
    renderCanvasEditor()
    await openOutline()
    const find = screen.getByRole("searchbox", { name: "Find on the canvas" })
    expect(find).toHaveFocus()
    await userEvent.type(find, "task")
    expect(screen.getByText("4 matches")).toBeInTheDocument()
  })

  it("closes with Escape, and the focus goes back to its button", async () => {
    setup()
    renderCanvasEditor()
    await openOutline()
    await userEvent.keyboard("{Escape}")
    expect(
      screen.queryByRole("navigation", { name: "Canvas outline" })
    ).toBeNull()
    expect(
      screen.getByRole("button", { name: "Outline", pressed: false })
    ).toHaveFocus()
  })

  it("closes, and the focus goes back to its button", async () => {
    setup()
    renderCanvasEditor()
    await openOutline()
    await userEvent.click(screen.getByRole("button", { name: "Close outline" }))
    expect(
      screen.queryByRole("navigation", { name: "Canvas outline" })
    ).toBeNull()
    expect(
      screen.getByRole("button", { name: "Outline", pressed: false })
    ).toHaveFocus()
  })
})

describe("Tab on the canvas", () => {
  it("goes through the items in reading order, each one's controls after it", async () => {
    setup()
    renderCanvasEditor()
    const ideas = await sectionNode("Ideas")
    const design = await nodeOf("Design")
    const build = await nodeOf("Build")
    const ship = await nodeOf("Ship")
    const later = await sectionNode("Later")
    act(() => pane().focus())

    await userEvent.tab()
    expect(ideas).toHaveFocus()
    // The section's own buttons come before what it holds.
    await userEvent.tab()
    expect(
      within(ideas).getByRole("button", { name: "Collapse section: Ideas" })
    ).toHaveFocus()
    await tabInto(design)
    expect(design).toHaveFocus()
    await userEvent.tab()
    expect(
      within(design).getByRole("button", { name: "Done: Design" })
    ).toHaveFocus()
    await userEvent.tab()
    expect(
      within(design).getByRole("button", { name: "Open details: Design" })
    ).toHaveFocus()
    await userEvent.tab()
    expect(build).toHaveFocus()
    await tabInto(ship)
    expect(ship).toHaveFocus()
    await tabInto(later)
    expect(later).toHaveFocus()
  })

  it("goes back with Shift+Tab, and from the first item to the canvas", async () => {
    setup()
    renderCanvasEditor()
    const ideas = await sectionNode("Ideas")
    const design = await nodeOf("Design")
    act(() => design.focus())
    await userEvent.tab({ shift: true })
    // Back to the last control of the item before it.
    expect(document.activeElement?.closest(".react-flow__node")).toBe(ideas)
    act(() => ideas.focus())
    await userEvent.tab({ shift: true })
    expect(pane()).toHaveFocus()
  })

  it("goes on to the line after the items, then to the tools", async () => {
    setup()
    renderCanvasEditor()
    const later = await sectionNode("Later")
    act(() => later.focus())
    let line: HTMLElement | null = null
    for (let i = 0; i < 5 && !line; i++) {
      await userEvent.tab()
      line = (document.activeElement as HTMLElement).closest(
        ".react-flow__edge"
      )
    }
    expect(line).toHaveAttribute("aria-label", "Line from “Design” to “Ship”")
    await userEvent.tab()
    expect(
      within(screen.getByRole("toolbar", { name: "Tools" })).getByRole(
        "button",
        { name: "Select" }
      )
    ).toHaveFocus()
    // Shift+Tab from the tools comes back to the last stop, the line.
    await userEvent.tab({ shift: true })
    expect(
      (document.activeElement as HTMLElement).closest(".react-flow__edge")
    ).toBe(line)
  })
})

describe("canvas keys", () => {
  it("pans the view with the arrows when nothing is selected", async () => {
    storeViewport(3, { x: 100, y: 200, zoom: 1 })
    setup()
    renderCanvasEditor()
    await card("Design")
    act(() => pane().focus())
    fireEvent.keyDown(pane(), { key: "ArrowRight" })
    await waitFor(() =>
      expect(readViewport(3)).toMatchObject({ x: 50, y: 200 })
    )
    fireEvent.keyDown(pane(), { key: "ArrowDown", shiftKey: true })
    await waitFor(() =>
      expect(readViewport(3)).toMatchObject({ x: 50, y: -50, zoom: 1 })
    )
  })

  it("keeps the focus on the canvas when the arrows pan from a focused item", async () => {
    setup()
    renderCanvasEditor()
    const design = await nodeOf("Design")
    act(() => design.focus())
    fireEvent.keyDown(design, { key: "ArrowRight" })
    // Panned out of view, the item is not drawn: the canvas holds the focus.
    expect(pane()).toHaveFocus()
    expect(screen.queryByText("1 card selected")).toBeNull()
  })

  it("says the same message again when it comes twice", async () => {
    setup()
    renderCanvasEditor()
    await card("Design")
    act(() => pane().focus())
    const status = () =>
      screen
        .getAllByRole("status")
        .find((s) => s.textContent?.includes("Nothing to redo"))
    fireEvent.keyDown(pane(), { key: "y", ctrlKey: true })
    await waitFor(() => expect(status()).toBeDefined())
    const first = status()!.textContent
    fireEvent.keyDown(pane(), { key: "y", ctrlKey: true })
    await waitFor(() => expect(status()!.textContent).not.toBe(first))
  })
})

describe("a section's size without dragging", () => {
  it("sets the selected section's width and height in fields", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    fireEvent.click(
      await screen.findByRole("region", { name: "Section: Ideas" })
    )
    expect(await screen.findByText("1 section selected")).toBeInTheDocument()
    const width = screen.getByRole("spinbutton", { name: "Width" })
    await userEvent.clear(width)
    await userEvent.type(width, "720{Enter}")
    const height = screen.getByRole("spinbutton", { name: "Height" })
    await userEvent.clear(height)
    await userEvent.type(height, "20{Enter}")
    await waitFor(() =>
      expect(updates(batches)).toContainEqual(
        expect.objectContaining({ id: 10, width: 720 })
      )
    )
    // Below the least a section may be: the least it may be.
    await waitFor(() =>
      expect(updates(batches)).toContainEqual(
        expect.objectContaining({ id: 10, height: expect.any(Number) })
      )
    )
    const sent = updates(batches).filter((u) => u.id === 10 && u.height)
    expect(sent.at(-1)!.height).toBeGreaterThan(20)
  })
})
