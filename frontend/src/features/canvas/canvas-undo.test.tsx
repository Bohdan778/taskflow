/**
 * Undo and Redo, copy and paste, Duplicate, layers and the keys of the
 * canvas (#225, spec 6.2 and 6.8). The steps, the clips and the guides are
 * in history.test.ts, clipboard.test.ts and snap.test.ts; dragging with
 * guides is checked in a real browser (Playwright).
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CanvasChanges } from "@/features/canvas/api"
import { CLIP_MARK } from "@/features/canvas/clipboard"
import { tokenStore } from "@/lib/auth/token-store"
import {
  canvasConnector,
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
const clientOf = (id: number) => canvasItem(id, 0).client_id

const key = (k: string, more: Partial<KeyboardEventInit> = {}) =>
  fireEvent.keyDown(pane(), {
    key: k,
    code: k.length === 1 ? `Key${k.toUpperCase()}` : k,
    ...more,
  })
const undoKey = () => key("z", { ctrlKey: true })
const redoKey = () => key("Z", { ctrlKey: true, shiftKey: true, code: "KeyZ" })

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

function sent(batches: CanvasChanges[]) {
  return {
    create: batches.flatMap((b) => b.items?.create ?? []),
    update: batches.flatMap((b) => b.items?.update ?? []),
    delete: batches.flatMap((b) => b.items?.delete ?? []),
    lines: batches.flatMap((b) => b.connectors?.create ?? []),
  }
}

/** A clipboard event with a clipboard, as the browser sends on Ctrl+C or Ctrl+V. */
function clipboardEvent(
  kind: "copy" | "paste",
  text = "",
  types: string[] = text ? ["text/plain"] : []
) {
  const data = new Map<string, string>([["text/plain", text]])
  const event = new Event(kind, { bubbles: true, cancelable: true })
  Object.assign(event, {
    clipboardData: {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      types,
    },
  })
  return { event, data }
}

const backend = project({ id: 4, name: "Backend", color: "#2563eb" })

describe("Undo and Redo", () => {
  it("Ctrl+Z after a card went into a project section puts the card back and leaves the task's project", async () => {
    const { batches, taskPatches } = stubCanvasEditor(3, {
      items: [
        canvasSection(10, "Backend", { project_id: 4, width: 600 }),
        canvasItem(2, 2, { x: 700, y: 80 }),
      ],
      tasks: [task({ id: 2, title: "Refresh tokens", project_id: null })],
      projects: [backend],
    })
    renderCanvasEditor()
    fireEvent.click(
      await screen.findByRole("article", { name: "Refresh tokens" })
    )
    await userEvent.click(
      await screen.findByRole("button", { name: "Move to section…" })
    )
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Project section: Backend" })
    )
    await waitFor(() =>
      expect(taskPatches).toEqual([{ taskId: 2, body: { project_id: 4 } }])
    )
    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 2)
          .at(-1)
      ).toMatchObject({ parent_client_id: clientOf(10) })
    )

    undoKey()

    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 2)
          .at(-1)
      ).toMatchObject({ id: 2, x: 700, y: 80, parent_client_id: null })
    )
    // The task stays in Backend: only the notice's Undo moves it back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(taskPatches).toHaveLength(1)
    expect(screen.getByRole("region", { name: "Notice" })).toHaveTextContent(
      "Moved “Refresh tokens” to Backend."
    )
  })

  it("brings back a removed note with its line, and Redo takes them off again", async () => {
    const { batches, items, connectors } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Ask Artem"), canvasItem(2, 2, { x: 600 })],
      connectors: [canvasConnector(5, 1, 2, { label: "asks" })],
      tasks: [task({ id: 2, title: "Refresh tokens" })],
    })
    renderCanvasEditor()
    const note = node(await screen.findByRole("note"))
    fireEvent.click(note)
    fireEvent.keyDown(note, { key: "Delete" })
    await waitFor(() => expect(sent(batches).delete).toEqual([1]))
    await waitFor(() => expect(connectors).toHaveLength(0))

    undoKey()

    expect(await screen.findByRole("note")).toHaveTextContent("Ask Artem")
    await waitFor(() =>
      expect(sent(batches).create).toContainEqual(
        expect.objectContaining({
          client_id: clientOf(1),
          kind: "note",
          data: { text: "Ask Artem", color: "yellow" },
        })
      )
    )
    await waitFor(() =>
      expect(sent(batches).lines).toContainEqual(
        expect.objectContaining({
          source_client_id: clientOf(1),
          target_client_id: clientOf(2),
          data: expect.objectContaining({ label: "asks" }),
        })
      )
    )
    await waitFor(() => expect(connectors).toHaveLength(1))

    redoKey()

    await waitFor(() =>
      expect(items.some((i) => i.kind === "note")).toBe(false)
    )
    expect(screen.queryByRole("note")).not.toBeInTheDocument()
  })

  it("goes by the letter on the key: Ctrl+Y on QWERTZ redoes, Ctrl+Я on the Ukrainian layout undoes", async () => {
    const { items } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Ask Artem")],
      tasks: [],
    })
    renderCanvasEditor()
    fireEvent.click(node(await screen.findByRole("note")))
    fireEvent.change(await screen.findByLabelText("Color"), {
      target: { value: "blue" },
    })
    await waitFor(() => expect(items[0].data).toMatchObject({ color: "blue" }))
    // Ukrainian: the Z key types "я".
    key("я", { ctrlKey: true, code: "KeyZ" })
    await waitFor(() =>
      expect(items[0].data).toMatchObject({ color: "yellow" })
    )
    // QWERTZ: Y lies where QWERTY has Z.
    key("y", { ctrlKey: true, code: "KeyZ" })
    await waitFor(() => expect(items[0].data).toMatchObject({ color: "blue" }))
  })

  it("the Undo and Redo buttons take back and redo a note's color", async () => {
    const { items } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Ask Artem")],
      tasks: [],
    })
    renderCanvasEditor()
    const undo = await screen.findByRole("button", { name: "Undo" })
    const redo = screen.getByRole("button", { name: "Redo" })
    expect(undo).toBeDisabled()
    expect(redo).toBeDisabled()
    fireEvent.click(node(await screen.findByRole("note")))
    fireEvent.change(await screen.findByLabelText("Color"), {
      target: { value: "blue" },
    })
    await waitFor(() => expect(items[0].data).toMatchObject({ color: "blue" }))
    await waitFor(() => expect(undo).toBeEnabled())

    await userEvent.click(undo)
    await waitFor(() =>
      expect(items[0].data).toMatchObject({ color: "yellow" })
    )
    expect(redo).toBeEnabled()
    await userEvent.click(redo)
    await waitFor(() => expect(items[0].data).toMatchObject({ color: "blue" }))
  })

  it("never brings back a note that became a task; the notice's Undo turns it back", async () => {
    const { items, taskCreates, taskDeletes } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Ask Artem\nBefore Friday", { x: 40, y: 80 })],
      tasks: [],
    })
    renderCanvasEditor()
    fireEvent.click(node(await screen.findByRole("note")))
    await userEvent.click(
      await screen.findByRole("button", { name: "Convert to task" })
    )
    await waitFor(() => expect(taskCreates).toHaveLength(1))
    expect(
      await screen.findByRole("article", { name: "Ask Artem" })
    ).toBeInTheDocument()

    undoKey()
    expect(await screen.findByText("Nothing to undo.")).toBeInTheDocument()
    expect(screen.queryByRole("note")).not.toBeInTheDocument()

    const notice = screen.getByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(taskDeletes).toEqual([900]))
    expect(await screen.findByRole("note")).toHaveTextContent("Ask Artem")
    // The canvas holds the note again, where it was, and no card.
    await waitFor(() =>
      expect(
        items.map((i) => [i.client_id, i.kind, i.x, i.y, i.task_id])
      ).toEqual([[clientOf(1), "note", 40, 80, null]])
    )
    expect(
      screen.queryByRole("article", { name: "Ask Artem" })
    ).not.toBeInTheDocument()
    // Nothing left to save when the test ends.
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)))
  })
})

describe("Undo after a conversion was undone", () => {
  it("never brings back the card of the deleted task", async () => {
    const { items, taskDeletes } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Ask Artem", { x: 40, y: 80 })],
      tasks: [],
    })
    renderCanvasEditor()
    fireEvent.click(node(await screen.findByRole("note")))
    await userEvent.click(
      await screen.findByRole("button", { name: "Convert to task" })
    )
    const card = await screen.findByRole("article", { name: "Ask Artem" })
    // A step of the card's own: it moves.
    fireEvent.click(card)
    key("ArrowRight", { code: "ArrowRight" })
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    const notice = screen.getByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(taskDeletes).toEqual([900]))
    expect(await screen.findByRole("note")).toBeInTheDocument()

    undoKey()

    expect(await screen.findByText("Nothing to undo.")).toBeInTheDocument()
    expect(
      screen.queryByRole("article", { name: "Ask Artem" })
    ).not.toBeInTheDocument()
    await waitFor(() => expect(items.map((i) => i.kind)).toEqual(["note"]))
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)))
  })
})

describe("copy, paste and Duplicate", () => {
  function setupTwo() {
    return stubCanvasEditor(3, {
      items: [
        canvasNote(1, "Ask Artem", { x: 40, y: 80 }),
        canvasItem(2, 2, { x: 400, y: 80 }),
      ],
      connectors: [canvasConnector(5, 1, 2)],
      tasks: [task({ id: 2, title: "Refresh tokens" })],
    })
  }

  it("Ctrl+D duplicates a note next to it and leaves the card out", async () => {
    const { batches } = setupTwo()
    renderCanvasEditor()
    await screen.findByRole("note")
    await screen.findByRole("article", { name: "Refresh tokens" })
    key("a", { ctrlKey: true })
    expect(await screen.findByText("2 items selected")).toBeInTheDocument()

    key("d", { ctrlKey: true })

    expect(
      await screen.findByRole("region", { name: "Notice" })
    ).toHaveTextContent(
      "Duplicated 1 item. A task card was left out: a task is on a canvas only once."
    )
    await waitFor(() =>
      expect(sent(batches).create).toEqual([
        expect.objectContaining({
          kind: "note",
          x: 64,
          y: 104,
          data: { text: "Ask Artem", color: "yellow" },
        }),
      ])
    )
    expect(sent(batches).create[0].client_id).not.toBe(clientOf(1))
    // The copy is new and on top; the line went with the card.
    expect(sent(batches).lines).toEqual([])
    expect(screen.getAllByRole("note")).toHaveLength(2)
  })

  it("copies the selection to the clipboard and pastes it a step further", async () => {
    const { batches } = setupTwo()
    renderCanvasEditor()
    const note = node(await screen.findByRole("note"))
    // The view: the pane's size on screen (jsdom has no layout).
    vi.spyOn(pane(), "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1200, 800)
    )
    fireEvent.click(note)
    note.focus()
    const copy = clipboardEvent("copy")
    document.dispatchEvent(copy.event)
    expect(copy.event.defaultPrevented).toBe(true)
    const text = copy.data.get("text/plain")!
    expect(text).toContain(CLIP_MARK)
    expect(JSON.parse(text).items).toEqual([
      expect.objectContaining({ kind: "note", x: 0, y: 0 }),
    ])

    const paste = clipboardEvent("paste", text)
    document.dispatchEvent(paste.event)
    await waitFor(() => expect(sent(batches).create).toHaveLength(1))
    expect(sent(batches).create[0]).toMatchObject({
      kind: "note",
      x: 64,
      y: 104,
    })
    // A second paste of the same copy lands a step further.
    document.dispatchEvent(clipboardEvent("paste", text).event)
    await waitFor(() => expect(sent(batches).create).toHaveLength(2))
    expect(sent(batches).create[1]).toMatchObject({ x: 88, y: 128 })
  })

  it("pastes the tab's last copy from an empty clipboard, but not over a picture", async () => {
    const { batches } = setupTwo()
    renderCanvasEditor()
    const note = node(await screen.findByRole("note"))
    fireEvent.click(note)
    note.focus()
    document.dispatchEvent(clipboardEvent("copy").event)
    // A picture copied since: no text, but not empty.
    const picture = clipboardEvent("paste", "", ["Files", "image/png"])
    document.dispatchEvent(picture.event)
    expect(picture.event.defaultPrevented).toBe(false)
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)))
    expect(batches).toEqual([])
    // A browser that keeps the clipboard from the page: the copy kept here.
    document.dispatchEvent(clipboardEvent("paste").event)
    await waitFor(() => expect(sent(batches).create).toHaveLength(1))
  })

  it("pastes a card from another canvas, with its section and line", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [],
      tasks: [task({ id: 7, title: "Rate limits" })],
    })
    renderCanvasEditor()
    await screen.findByText(/This canvas is empty/)
    // The board is loaded: the task is known here.
    await screen.findByText("Rate limits")
    // The view: the pane's size on screen (jsdom has no layout), so the
    // paste lands in its middle, as in a browser. (An empty canvas no
    // longer fits its view to what comes first.)
    vi.spyOn(pane(), "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1200, 800)
    )
    const clip = {
      mark: CLIP_MARK,
      version: 1,
      id: "from-8",
      canvasId: 8,
      origin: { x: 5000, y: 5000 },
      items: [
        {
          key: "s",
          kind: "section",
          x: 0,
          y: 0,
          width: 600,
          height: 300,
          z: 0,
          parent: null,
          data: { name: "Ideas", collapsed: false },
          projectId: null,
        },
        {
          key: "c",
          kind: "task",
          x: 40,
          y: 80,
          width: 240,
          height: 112,
          z: 2,
          parent: "s",
          taskId: 7,
        },
        {
          key: "n",
          kind: "note",
          x: 300,
          y: 80,
          width: 200,
          height: 120,
          z: 3,
          parent: "s",
          data: { text: "Why", color: "pink" },
        },
        {
          key: "gone",
          kind: "task",
          x: 0,
          y: 400,
          width: 240,
          height: 112,
          z: 4,
          parent: null,
          taskId: 99,
        },
      ],
      lines: [{ source: "c", target: "n", data: { label: "why" } }],
    }
    pane().focus()
    document.dispatchEvent(clipboardEvent("paste", JSON.stringify(clip)).event)
    expect(
      await screen.findByRole("article", { name: "Rate limits" })
    ).toBeInTheDocument()
    await waitFor(() => expect(sent(batches).create).toHaveLength(3))
    const created = sent(batches).create
    const section = created.find((c) => c.kind === "section")!
    expect(created.find((c) => c.kind === "task")).toMatchObject({
      task_id: 7,
      parent_client_id: section.client_id,
    })
    // An unknown task's card is left out and said so.
    expect(screen.getByRole("region", { name: "Notice" })).toHaveTextContent(
      "Pasted 3 items. A task card was left out"
    )
    await waitFor(() =>
      expect(sent(batches).lines).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({ label: "why" }),
        }),
      ])
    )
  })

  it("refuses a paste that would take the canvas past 2000 lines", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [
        canvasNote(1, "One", { x: 40 }),
        canvasNote(2, "Two", { x: 400 }),
      ],
      connectors: Array.from({ length: 2000 }, (_, n) =>
        canvasConnector(n + 1, 1, 2)
      ),
      tasks: [],
    })
    renderCanvasEditor()
    await screen.findAllByRole("note")
    const clip = {
      mark: CLIP_MARK,
      version: 1,
      id: "lines",
      canvasId: 8,
      origin: { x: 0, y: 0 },
      items: [
        {
          key: "a",
          kind: "note",
          x: 0,
          y: 0,
          width: 200,
          height: 120,
          z: 1,
          parent: null,
          data: { text: "A" },
        },
        {
          key: "b",
          kind: "note",
          x: 300,
          y: 0,
          width: 200,
          height: 120,
          z: 2,
          parent: null,
          data: { text: "B" },
        },
      ],
      lines: [{ source: "a", target: "b", data: {} }],
    }
    pane().focus()
    document.dispatchEvent(clipboardEvent("paste", JSON.stringify(clip)).event)
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A canvas holds up to 2000 lines"
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)))
    expect(batches).toEqual([])
  })

  it("leaves a copy or paste in a field to the field", async () => {
    const { batches } = setupTwo()
    renderCanvasEditor()
    const note = node(await screen.findByRole("note"))
    fireEvent.click(note)
    const field = document.createElement("input")
    pane().appendChild(field)
    field.focus()
    const copy = clipboardEvent("copy")
    document.dispatchEvent(copy.event)
    expect(copy.event.defaultPrevented).toBe(false)
    field.remove()
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(batches).toEqual([])
  })
})

describe("layers and keys", () => {
  function setupNotes() {
    return stubCanvasEditor(3, {
      items: [
        canvasNote(1, "Low", { x: 40, y: 80, z: 1 }),
        canvasNote(2, "Mid", { x: 300, y: 80, z: 2 }),
        canvasNote(3, "High", { x: 600, y: 80, z: 3 }),
      ],
      tasks: [],
    })
  }

  it("] brings the selection to the front, [ sends it to the back", async () => {
    const { items } = setupNotes()
    renderCanvasEditor()
    fireEvent.click(await screen.findByRole("group", { name: "Note: Low" }))
    key("]", { code: "BracketRight" })
    await waitFor(() => expect(items.find((i) => i.id === 1)?.z).toBe(4))
    fireEvent.click(await screen.findByRole("group", { name: "Note: High" }))
    key("[", { code: "BracketLeft" })
    await waitFor(() => expect(items.find((i) => i.id === 3)?.z).toBe(1))
  })

  it("the selection's menu duplicates and restacks too", async () => {
    const { items } = setupNotes()
    renderCanvasEditor()
    fireEvent.click(await screen.findByRole("group", { name: "Note: High" }))
    await userEvent.click(screen.getByRole("button", { name: "More actions" }))
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /Send to back/ })
    )
    await waitFor(() => expect(items.find((i) => i.id === 3)?.z).toBe(0))
  })

  it("an arrow on a focused node moves it 1 px, once", async () => {
    const { batches } = setupNotes()
    renderCanvasEditor()
    const low = await screen.findByRole("group", { name: "Note: Low" })
    fireEvent.click(low)
    low.focus()
    fireEvent.keyDown(low, { key: "ArrowRight", code: "ArrowRight" })
    await waitFor(() => expect(sent(batches).update).not.toEqual([]))
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    expect(sent(batches).update).toEqual([
      expect.objectContaining({ id: 1, x: 41, y: 80 }),
    ])
    // React Flow's own 5 px move of a focused node (which would go through
    // the drop: snapping, sections, a task's project) never runs.
    expect(screen.queryByText(/Moved selected node/)).not.toBeInTheDocument()
  })

  it("Ctrl+A selects everything and Shift+arrows move it by 10", async () => {
    const { batches } = setupNotes()
    renderCanvasEditor()
    await screen.findAllByRole("note")
    key("a", { ctrlKey: true })
    expect(await screen.findByText("3 items selected")).toBeInTheDocument()
    key("ArrowRight", { shiftKey: true })
    // Two presses are two tasks of the browser, so two steps.
    await act(() => Promise.resolve())
    key("ArrowDown")
    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 1)
          .at(-1)
      ).toMatchObject({ x: 50, y: 81 })
    )
    // Each press is a step of its own: Undo takes the 1 px back first.
    undoKey()
    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 3)
          .at(-1)
      ).toMatchObject({ x: 610, y: 80 })
    )
  })
})
