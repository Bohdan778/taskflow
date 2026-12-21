/**
 * Notes and text in the canvas editor (#222): made with the Note (N) and
 * Text (T) tools, edited in place, styled from the selection bar, and a
 * note turned into a task with "Convert to task" (spec 6.4). Their sizes
 * and the look of the colors are checked in a real browser (Playwright);
 * the logic is in notes.test.ts and sync.test.ts.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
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

/** Every item create and update sent, all batches together. */
function sent(batches: CanvasChanges[]) {
  return {
    create: batches.flatMap((b) => b.items?.create ?? []),
    update: batches.flatMap((b) => b.items?.update ?? []),
    delete: batches.flatMap((b) => b.items?.delete ?? []),
    lines: batches.flatMap((b) => b.connectors?.create ?? []),
  }
}

/** Picks a tool with its key, then clicks the canvas where its hint says. */
async function place(key: string, hint: RegExp) {
  fireEvent.keyDown(pane(), { key })
  fireEvent.pointerDown(screen.getByText(hint).parentElement!, {
    button: 0,
    clientX: 300,
    clientY: 300,
  })
}

describe("notes and text on the canvas", () => {
  it("N and a click make a note being edited; Escape keeps its text", async () => {
    const { items } = stubCanvasEditor(3, {
      items: [canvasItem(1, 1)],
      tasks: [task({ id: 1, title: "Design" })],
    })
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })

    await place("n", /Click where the note goes/)

    const field = await screen.findByRole("textbox", { name: "Note text" })
    expect(field).toHaveFocus()
    await userEvent.type(field, "Ask Artem{Enter}about limits")
    fireEvent.keyDown(field, { key: "Escape" })

    expect(
      screen.queryByRole("textbox", { name: "Note text" })
    ).not.toBeInTheDocument()
    const note = await screen.findByRole("note")
    expect(note).toHaveTextContent("Ask Artem")
    expect(note).toHaveAttribute("data-color", "yellow")
    await waitFor(() =>
      expect(items.find((i) => i.kind === "note")?.data).toEqual({
        text: "Ask Artem\nabout limits",
        color: "yellow",
      })
    )
  })

  it("T makes a text; one left empty goes", async () => {
    const { batches, items } = stubCanvasEditor(3, {
      items: [canvasItem(1, 1)],
      tasks: [task({ id: 1, title: "Design" })],
    })
    renderCanvasEditor()
    await screen.findByRole("article", { name: "Design" })

    await place("t", /Click where the text goes/)
    const field = await screen.findByRole("textbox", { name: "Text" })
    fireEvent.keyDown(field, { key: "Escape" })

    await waitFor(() =>
      expect(
        document.querySelector(".react-flow__node-text")
      ).not.toBeInTheDocument()
    )
    expect(await screen.findByText("Removed the empty text.")).toBeTruthy()
    // Never saved, or saved and taken off again: either way none is left.
    await waitFor(() =>
      expect(items.filter((i) => i.kind === "text")).toHaveLength(0)
    )
    expect(batches.flatMap((b) => b.items?.update ?? []).length).toBe(0)
  })

  it("changes a note's color and a text's size, bold and color from the bar", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [
        canvasNote(1, "Idea"),
        canvasItem(2, 0, {
          kind: "text",
          task_id: null,
          x: 600,
          width: 120,
          height: 32,
          data: { text: "Stage C", size: "m", bold: false, color: "default" },
        }),
      ],
      tasks: [],
    })
    renderCanvasEditor()

    fireEvent.click(node(await screen.findByRole("note")))
    expect(await screen.findByText("1 note selected")).toBeInTheDocument()
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Color" }),
      "Blue"
    )
    await waitFor(() =>
      expect(sent(batches).update).toContainEqual(
        expect.objectContaining({
          id: 1,
          data: { text: "Idea", color: "blue" },
        })
      )
    )

    fireEvent.click(node(screen.getByText(/Stage C/)))
    expect(await screen.findByText("1 text selected")).toBeInTheDocument()
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Size" }),
      "XL"
    )
    await userEvent.click(screen.getByRole("button", { name: "Bold" }))
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Color" }),
      "Violet"
    )
    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 2)
          .at(-1)
      ).toEqual(
        expect.objectContaining({
          data: { text: "Stage C", size: "xl", bold: true, color: "violet" },
        })
      )
    )
    expect(screen.getByText(/Stage C/).closest(".canvas-text")).toHaveAttribute(
      "data-color",
      "violet"
    )
  })

  it("edits a note's text on a double click", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Draft")],
      tasks: [],
    })
    renderCanvasEditor()
    const note = await screen.findByRole("note")

    fireEvent.doubleClick(node(note))
    const field = await screen.findByRole("textbox", { name: "Note text" })
    expect(field).toHaveValue("Draft")
    await userEvent.type(field, " plan")
    // Leaving the field keeps the text too.
    act(() => field.blur())

    await waitFor(() =>
      expect(sent(batches).update).toContainEqual(
        expect.objectContaining({
          id: 1,
          data: { text: "Draft plan", color: "yellow" },
        })
      )
    )
  })

  it("turns a note into a task: its card takes the note's place, section and lines", async () => {
    const backend = project({ id: 7, name: "Backend" })
    const section = canvasSection(10, "Backend", {
      project_id: 7,
      x: 0,
      y: 0,
      width: 900,
      height: 600,
    })
    const note = canvasNote(1, "Ask Artem about limits\nBefore Friday", {
      parent_id: 10,
      x: 40,
      y: 80,
      width: 260,
      z: 4,
    })
    const { batches, items, connectors, taskCreates } = stubCanvasEditor(3, {
      items: [
        section,
        note,
        canvasItem(2, 2, { x: 500, y: 80, parent_id: 10 }),
      ],
      connectors: [canvasConnector(20, 1, 2, { color: "red", label: "asks" })],
      tasks: [task({ id: 2, title: "Rate limits", project_id: 7 })],
      projects: [backend],
    })
    renderCanvasEditor()

    fireEvent.click(node(await screen.findByRole("note")))
    await userEvent.click(
      await screen.findByRole("button", { name: "Convert to task" })
    )

    // The task is made in the section's project, the rest as description.
    await waitFor(() => expect(taskCreates).toHaveLength(1))
    expect(taskCreates[0]).toMatchObject({
      title: "Ask Artem about limits",
      description: "Before Friday",
      project_id: 7,
    })
    expect(
      await screen.findByRole("article", { name: "Ask Artem about limits" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("note")).not.toBeInTheDocument()

    await waitFor(() =>
      expect(items.some((i) => i.kind === "note")).toBe(false)
    )
    const made = items.find((i) => i.task_id === 900)!
    expect(made).toMatchObject({ x: 40, y: 80, width: 260, z: 4 })
    expect(made.parent_id).toBe(10)
    const { delete: deleted, lines } = sent(batches)
    expect(deleted).toContain(1)
    expect(lines).toEqual([
      expect.objectContaining({
        source_client_id: made.client_id,
        target_client_id: canvasItem(2, 2).client_id,
        data: expect.objectContaining({ color: "red", label: "asks" }),
      }),
    ])
    await waitFor(() => expect(connectors).toHaveLength(1))
    expect(connectors[0]).toMatchObject({ source_id: made.id, target_id: 2 })
    // Seen in the notice under the canvas, and read out.
    expect(
      await screen.findAllByText(
        "Converted the note to the task “Ask Artem about limits” in Backend."
      )
    ).toHaveLength(2)
  })

  it("converts a note pressed while it is still typed in", async () => {
    const { taskCreates } = stubCanvasEditor(3, {
      items: [canvasNote(1, "")],
      tasks: [],
    })
    renderCanvasEditor()
    fireEvent.doubleClick(node(await screen.findByRole("note")))
    const field = await screen.findByRole("textbox", { name: "Note text" })
    await userEvent.type(field, "Call Ana")

    const convert = screen.getByRole("button", { name: "Convert to task" })
    expect(convert).toBeEnabled()
    await userEvent.click(convert)

    await waitFor(() => expect(taskCreates).toHaveLength(1))
    expect(taskCreates[0]).toMatchObject({ title: "Call Ana" })
    expect(
      await screen.findByRole("article", { name: "Call Ana" })
    ).toBeInTheDocument()
  })

  it("offers no Convert to task for an empty note", async () => {
    stubCanvasEditor(3, { items: [canvasNote(1, "  ")], tasks: [] })
    renderCanvasEditor()

    fireEvent.click(node(await screen.findByRole("note")))

    expect(
      await screen.findByRole("button", { name: "Convert to task" })
    ).toBeDisabled()
  })

  it("keeps the note when the task cannot be made", async () => {
    const { items } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Ask Artem")],
      tasks: [],
      taskCreate: () =>
        new Response(
          JSON.stringify({
            error: { code: "server_error", message: "Try later." },
          }),
          { status: 500, headers: { "Content-Type": "application/json" } }
        ),
    })
    renderCanvasEditor()

    fireEvent.click(node(await screen.findByRole("note")))
    await userEvent.click(
      await screen.findByRole("button", { name: "Convert to task" })
    )

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Could not convert the note.*The note stays\./
    )
    expect(screen.getByRole("note")).toBeInTheDocument()
    expect(items.map((i) => i.kind)).toEqual(["note"])
  })
})

describe("the size of notes and text", () => {
  // jsdom has no layout: React Flow measures every note and text at the
  // fallback size of the stub (1200 × 800), so a note's saved size is
  // 480 × 800 once it follows its measured one.
  it("is not saved when the canvas opens", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Idea")],
      tasks: [],
    })
    renderCanvasEditor()
    await screen.findByRole("note")
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(batches).toEqual([])
  })

  it("follows the measured size once an edit ends, even with the same text", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Idea")],
      tasks: [],
    })
    renderCanvasEditor()
    fireEvent.doubleClick(node(await screen.findByRole("note")))
    const field = await screen.findByRole("textbox", { name: "Note text" })
    // Nothing is saved while the note is edited.
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(batches).toEqual([])

    fireEvent.keyDown(field, { key: "Escape" })

    await waitFor(() =>
      expect(sent(batches).update).toEqual([{ id: 1, width: 480, height: 800 }])
    )
  })

  it("ends the edit with Ctrl+Enter, and Delete in the field leaves the note", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Idea")],
      tasks: [],
    })
    renderCanvasEditor()
    fireEvent.doubleClick(node(await screen.findByRole("note")))
    const field = await screen.findByRole("textbox", { name: "Note text" })
    fireEvent.keyDown(field, { key: "Delete" })
    fireEvent.keyDown(field, { key: "Backspace" })
    await userEvent.type(field, "!")
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true })

    expect(
      screen.queryByRole("textbox", { name: "Note text" })
    ).not.toBeInTheDocument()
    expect(screen.getByRole("note")).toHaveTextContent("Idea!")
    await waitFor(() =>
      expect(sent(batches).update).toContainEqual(
        expect.objectContaining({
          id: 1,
          data: { text: "Idea!", color: "yellow" },
        })
      )
    )
    expect(sent(batches).delete).toEqual([])
  })

  it("puts a card from the panel clear of the notes", async () => {
    const { batches } = stubCanvasEditor(3, {
      // jsdom measures the note at 1200 × 800 (the stub's fallback); it
      // covers the middle of the view (0, 0 here), where the card would go.
      items: [canvasNote(1, "Idea", { x: -600, y: -400 })],
      tasks: [task({ id: 5, title: "Write API docs" })],
    })
    storeViewport(3, { x: 0, y: 0, zoom: 1 })
    renderCanvasEditor()
    await screen.findByRole("note")

    await userEvent.click(
      await screen.findByRole("button", {
        name: "Add to canvas: Write API docs",
      })
    )

    await waitFor(() => expect(sent(batches).create).toHaveLength(1))
    const [card] = sent(batches).create
    const overlaps =
      card.x < 600 &&
      card.x + card.width > -600 &&
      card.y < 400 &&
      card.y + card.height > -400
    expect(overlaps).toBe(false)
  })
})

describe("editing a note", () => {
  it("goes on when the window loses the focus", async () => {
    const { batches } = stubCanvasEditor(3, {
      items: [canvasNote(1, "Idea")],
      tasks: [],
    })
    renderCanvasEditor()
    fireEvent.doubleClick(node(await screen.findByRole("note")))
    const field = await screen.findByRole("textbox", { name: "Note text" })

    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false)
    fireEvent.blur(field)
    hasFocus.mockRestore()

    expect(screen.getByRole("textbox", { name: "Note text" })).toBe(field)
    expect(sent(batches).update).toEqual([])
  })

  it("is not ended by Escape while a character is being composed", async () => {
    stubCanvasEditor(3, { items: [canvasNote(1, "Idea")], tasks: [] })
    renderCanvasEditor()
    fireEvent.doubleClick(node(await screen.findByRole("note")))
    const field = await screen.findByRole("textbox", { name: "Note text" })

    fireEvent.keyDown(field, { key: "Escape", isComposing: true })

    expect(screen.getByRole("textbox", { name: "Note text" })).toBe(field)
  })
})
