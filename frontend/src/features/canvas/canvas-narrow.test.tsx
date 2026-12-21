/**
 * The canvas on phones and narrow screens (#227, spec 6.11): narrower than
 * 768 px a view without editing (pan, zoom, open a task, mark it done),
 * from 768 to 1023 px the Tasks panel and the Outline over the canvas.
 * React Flow's own pan and pinch are checked in a real browser (e2e).
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { CLIP_MARK, clipText } from "@/features/canvas/clipboard"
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
import { stubWindowWidth } from "@/test/window-width"

allowSlowBoardRenders()

let restore: () => void
let width: ReturnType<typeof stubWindowWidth>
beforeEach(() => {
  restore = stubReactFlowGeometry()
})
afterEach(() => {
  restore()
  width.restore()
  vi.restoreAllMocks()
  localStorage.clear()
  tokenStore.clearToken("logout")
})

/** A note on the canvas, as GET /canvases/{id} returns it. */
function canvasNote(
  id: number,
  text: string,
  overrides: Parameters<typeof canvasItem>[2] = {}
) {
  return canvasItem(id, 0, {
    kind: "note",
    task_id: null,
    width: 200,
    height: 120,
    data: { text, color: "yellow" },
    ...overrides,
  })
}

/** A paste of one canvas note, as Ctrl+V sends it. */
function pasteOfNote() {
  const text = clipText({
    mark: CLIP_MARK,
    version: 1,
    id: "clip-1",
    canvasId: 3,
    origin: { x: 0, y: 0 },
    items: [
      {
        key: "n1",
        kind: "note",
        x: 0,
        y: 0,
        width: 200,
        height: 120,
        z: 1,
        parent: null,
        data: { text: "Pasted", color: "yellow" },
      },
    ],
    lines: [],
  })
  const event = new Event("paste", { bubbles: true, cancelable: true })
  Object.assign(event, {
    clipboardData: {
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  })
  return event
}

/**
 * Card 1 (Design) on its own, "Ideas" (id 10) with card 2 (Build) in it,
 * a note (id 30), and "Later" (id 11), collapsed, with card 4 (Retro).
 */
function setup(connectors: ReturnType<typeof canvasConnector>[] = []) {
  return stubCanvasEditor(3, {
    connectors,
    items: [
      canvasItem(1, 1, { x: 700, y: 20 }),
      canvasSection(10, "Ideas", { width: 600, height: 300 }),
      canvasItem(2, 2, { parent_id: 10, x: 40, y: 80 }),
      canvasNote(30, "Remember the logo", { x: 700, y: 200 }),
      canvasSection(11, "Later", {
        y: 400,
        width: 600,
        height: 300,
        data: { name: "Later", collapsed: true },
      }),
      canvasItem(4, 4, { parent_id: 11, x: 40, y: 480 }),
    ],
    tasks: [
      task({ id: 1, title: "Design" }),
      task({ id: 2, title: "Build", status: "in_progress" }),
      task({ id: 4, title: "Retro" }),
    ],
  })
}

const card = (name: string) => screen.findByRole("article", { name })
const node = (element: HTMLElement) =>
  element.closest<HTMLElement>(".react-flow__node")!
const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!
const BANNER = "Editing is available on a larger screen"

describe("narrower than 768 px", () => {
  beforeEach(() => {
    width = stubWindowWidth(390)
  })

  it("shows the canvas without its editing tools", async () => {
    setup()
    renderCanvasEditor()
    await card("Design")
    expect(screen.getByText(BANNER)).toBeVisible()
    expect(screen.queryByRole("toolbar", { name: "Tools" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Redo" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Tasks panel" })).toBeNull()
    expect(screen.queryByRole("complementary", { name: "Tasks" })).toBeNull()
    // Collapse and Rename would change the canvas.
    expect(
      screen.queryByRole("button", { name: "Collapse section: Ideas" })
    ).toBeNull()
    expect(
      screen.queryByRole("button", { name: "Rename section: Ideas" })
    ).toBeNull()
    // Screen readers hear the keys of the view, not the editor's.
    const described = node(await card("Design")).getAttribute(
      "aria-describedby"
    )!
    expect(document.getElementById(described)).toHaveTextContent(
      "Enter opens a card's task, the arrow keys move the view."
    )
    expect(document.getElementById(described)).not.toHaveTextContent(
      /Delete|Space selects/
    )
    // The minimap starts off on a phone.
    expect(document.querySelector(".react-flow__minimap")).toBeNull()
    // Zoom and the Outline stay.
    expect(screen.getByRole("button", { name: "Outline" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeEnabled()
  })

  it("marks a task done from its card", async () => {
    const { requests, batches } = setup()
    renderCanvasEditor()
    const design = await card("Design")
    // d3-zoom's mousedown needs a window jsdom's userEvent does not give
    // (the pane pans on a drag here): the click alone.
    fireEvent.click(
      within(design).getByRole("button", { name: "Done: Design" })
    )
    await waitFor(() =>
      expect(
        within(design).getByRole("button", { name: "Done: Design" })
      ).toHaveAttribute("aria-pressed", "true")
    )
    const patch = requests.find((r) => r.method === "PATCH")!
    expect(new URL(patch.url).pathname).toBe("/api/v1/tasks/1/status")
    // The Done button does not open the details too.
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(batches).toEqual([])
  })

  it("opens a task's details with a tap on its card, without selecting it", async () => {
    setup()
    renderCanvasEditor()
    fireEvent.click(await card("Design"))
    expect(
      await screen.findByRole("dialog", { name: "Design" })
    ).toBeInTheDocument()
    expect(screen.queryByText("1 card selected")).toBeNull()
  })

  it("opens a task once on a double tap: Back goes back to the canvas", async () => {
    setup()
    const { router } = renderCanvasEditor()
    const design = await card("Design")
    // A double tap: two clicks and a double click on the card.
    fireEvent.click(design)
    await screen.findByRole("dialog", { name: "Design" })
    fireEvent.click(design)
    fireEvent.doubleClick(design)
    expect(router.state.location.pathname).toBe("/canvas/3/tasks/1")
    await act(() => router.navigate(-1))
    expect(router.state.location.pathname).toBe("/canvas/3")
  })

  it("never edits by keyboard: tools, Delete, Undo and Enter on a note do nothing", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await card("Design")
    const canvas = pane()
    canvas.focus()
    for (const key of ["k", "n", "f", "s", "p", "e", "c"]) {
      fireEvent.keyDown(canvas, { key })
    }
    fireEvent.keyDown(canvas, { key: "a", ctrlKey: true })
    fireEvent.keyDown(canvas, { key: "Delete" })
    fireEvent.keyDown(canvas, { key: "z", ctrlKey: true })
    expect(screen.queryByText(/\d+ (cards?|items?) selected/)).toBeNull()
    expect(screen.queryByText(/Esc to stop/)).toBeNull()
    // Enter on a note would edit it.
    const note = await screen.findByRole("group", {
      name: "Note: Remember the logo",
    })
    note.focus()
    fireEvent.keyDown(note, { key: "Enter" })
    expect(screen.queryByRole("textbox")).toBeNull()
    // A double click on the empty canvas would open Quick Create.
    fireEvent.doubleClick(canvas.querySelector(".react-flow__pane")!)
    expect(screen.queryByRole("textbox")).toBeNull()
    // A paste would add the copied items (see the wide check below).
    canvas.focus()
    const paste = pasteOfNote()
    act(() => {
      document.dispatchEvent(paste)
    })
    expect(paste.defaultPrevented).toBe(false)
    expect(screen.queryByText("Pasted")).toBeNull()
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(batches).toEqual([])
  })

  it("the arrows on a focused item pan the view, and Space selects nothing", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    const note = await screen.findByRole("group", {
      name: "Note: Remember the logo",
    })
    const viewport = document.querySelector<HTMLElement>(
      ".react-flow__viewport"
    )!
    const before = viewport.style.transform
    note.focus()
    fireEvent.keyDown(note, { key: " ", code: "Space" })
    fireEvent.keyDown(note, { key: "ArrowRight" })
    await waitFor(() => expect(viewport.style.transform).not.toBe(before))
    expect(screen.queryByText(/\d+ (cards?|items?|notes?) selected/)).toBeNull()
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(batches).toEqual([])
  })

  it("Enter on a card still opens its details", async () => {
    setup()
    renderCanvasEditor()
    const node = (await card("Design")).closest<HTMLElement>(
      ".react-flow__node"
    )!
    fireEvent.keyDown(node, { key: "Enter" })
    expect(
      await screen.findByRole("dialog", { name: "Design" })
    ).toBeInTheDocument()
  })

  it("the Outline shows an item without expanding its collapsed section", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await card("Design")
    await userEvent.click(screen.getByRole("button", { name: "Outline" }))
    const outline = await screen.findByRole("navigation", {
      name: "Canvas outline",
    })
    await userEvent.click(
      within(outline).getByRole("button", { name: "Task: Retro, To do" })
    )
    // The Outline makes way on a phone; "Later" stays collapsed and gets
    // the focus in place of the card it hides.
    await waitFor(() =>
      expect(
        screen.queryByRole("navigation", { name: "Canvas outline" })
      ).toBeNull()
    )
    // Read again on each try: React Flow may draw the section's node anew
    // while the view moves (a node kept from before is no longer the one
    // in the page).
    const later = () =>
      node(screen.getByRole("region", { name: "Section: Later" }))
    await waitFor(() => expect(later()).toHaveFocus(), { timeout: 3000 })
    expect(screen.queryByRole("article", { name: "Retro" })).toBeNull()
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(batches).toEqual([])
  })
  it("the Outline shows a line to a hidden card by its collapsed section", async () => {
    // A line from Design to Retro, which "Later" hides.
    const { batches } = setup([canvasConnector(20, 1, 4)])
    renderCanvasEditor()
    await card("Design")
    await userEvent.click(screen.getByRole("button", { name: "Outline" }))
    const outline = await screen.findByRole("navigation", {
      name: "Canvas outline",
    })
    await userEvent.click(
      within(outline).getByRole("button", {
        name: "Line: “Design” to “Retro”",
      })
    )
    const later = () =>
      node(screen.getByRole("region", { name: "Section: Later" }))
    await waitFor(() => expect(later()).toHaveFocus(), { timeout: 3000 })
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(batches).toEqual([])
  })
})

describe("from 768 to 1023 px", () => {
  beforeEach(() => {
    width = stubWindowWidth(900)
  })

  it("keeps the editor and opens the Tasks panel over the canvas", async () => {
    setup()
    renderCanvasEditor()
    await card("Design")
    expect(screen.queryByText(BANNER)).toBeNull()
    expect(screen.getByRole("toolbar", { name: "Tools" })).toBeInTheDocument()
    // Closed at first: over the canvas it would hide most of it.
    const toggle = screen.getByRole("button", { name: "Tasks panel" })
    expect(toggle).toHaveAttribute("aria-pressed", "false")
    expect(screen.queryByRole("complementary", { name: "Tasks" })).toBeNull()
    expect(toggle).not.toHaveAttribute("aria-controls")

    await userEvent.click(toggle)
    const panel = screen.getByRole("complementary", { name: "Tasks" })
    expect(panel.parentElement).toHaveClass("absolute")
    expect(toggle).toHaveAttribute("aria-controls", panel.parentElement!.id)

    // Esc in the search with words in it leaves the panel open (the
    // browser clears the words).
    const search = within(panel).getByRole("searchbox", {
      name: "Search tasks",
    })
    await userEvent.type(search, "dom")
    fireEvent.keyDown(search, { key: "Escape" })
    expect(
      screen.getByRole("complementary", { name: "Tasks" })
    ).toBeInTheDocument()

    // Esc closes it, back to its button.
    fireEvent.keyDown(within(panel).getByRole("tab", { name: "Tasks" }), {
      key: "Escape",
    })
    expect(screen.queryByRole("complementary", { name: "Tasks" })).toBeNull()
    expect(toggle).toHaveFocus()
  })

  it("lays the Outline over the canvas too", async () => {
    setup()
    renderCanvasEditor()
    await card("Design")
    await userEvent.click(screen.getByRole("button", { name: "Outline" }))
    const outline = await screen.findByRole("navigation", {
      name: "Canvas outline",
    })
    expect(outline.closest("aside")!.parentElement).toHaveClass("absolute")
  })
})

describe("the window changes width", () => {
  it("goes to the view without editing and back", async () => {
    width = stubWindowWidth(1440)
    setup()
    renderCanvasEditor()
    const design = await card("Design")
    // Beside a full editor the panel is open, and a click selects.
    expect(
      screen.getByRole("complementary", { name: "Tasks" }).parentElement
    ).not.toHaveClass("absolute")
    fireEvent.click(design)
    expect(await screen.findByText("1 card selected")).toBeInTheDocument()
    // The same paste as in the view without editing is taken here.
    pane().focus()
    const paste = pasteOfNote()
    act(() => {
      document.dispatchEvent(paste)
    })
    expect(paste.defaultPrevented).toBe(true)
    fireEvent.click(design)
    expect(await screen.findByText("1 card selected")).toBeInTheDocument()

    act(() => width.set(390))
    expect(await screen.findByText(BANNER)).toBeVisible()
    expect(screen.queryByText("1 card selected")).toBeNull()
    expect(screen.queryByRole("toolbar", { name: "Tools" })).toBeNull()
    expect(screen.queryByRole("complementary", { name: "Tasks" })).toBeNull()

    expect(document.querySelector(".react-flow__minimap")).toBeNull()

    act(() => width.set(1280))
    expect(screen.queryByText(BANNER)).toBeNull()
    expect(document.querySelector(".react-flow__minimap")).not.toBeNull()
    expect(screen.getByRole("toolbar", { name: "Tools" })).toBeInTheDocument()
    expect(
      screen.getByRole("complementary", { name: "Tasks" })
    ).toBeInTheDocument()
  })

  it("ends a note being typed, keeping its words, and puts a notice away", async () => {
    width = stubWindowWidth(900)
    const { batches } = setup()
    renderCanvasEditor()
    await card("Design")
    // A notice with Undo: a Quick Create.
    fireEvent.doubleClick(
      document.querySelector<HTMLElement>(".react-flow__pane")!,
      { clientX: 300, clientY: 650 }
    )
    await userEvent.type(
      await screen.findByRole("textbox", { name: "New task title" }),
      "Renew domain{Enter}"
    )
    expect(
      await screen.findByRole("region", { name: "Notice" })
    ).toHaveTextContent("Created “Renew domain”.")
    // A note being typed in.
    fireEvent.doubleClick(
      await screen.findByRole("group", { name: "Note: Remember the logo" })
    )
    const field = await screen.findByRole("textbox", { name: "Note text" })
    await userEvent.type(field, " soon")
    expect(field).toHaveFocus()

    act(() => width.set(390))
    expect(await screen.findByText(BANNER)).toBeVisible()
    expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull()
    expect(screen.queryByRole("region", { name: "Notice" })).toBeNull()
    await waitFor(() =>
      expect(batches.flatMap((b) => b.items?.update ?? [])).toContainEqual(
        expect.objectContaining({
          id: 30,
          data: { text: "Remember the logo soon", color: "yellow" },
        })
      )
    )
  })
})
