import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { TASK_DRAG_TYPE } from "@/features/canvas/tasks-panel"
import { tokenStore } from "@/lib/auth/token-store"
import { canvasItem, renderCanvasEditor, stubCanvasEditor } from "@/test/canvas"
import { stubReactFlowGeometry } from "@/test/react-flow"
import { apiError } from "@/test/render-app"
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

const backend = project({ id: 5, name: "Backend", color: "#2563eb" })

function setup(
  options: { changes?: Parameters<typeof stubCanvasEditor>[1]["changes"] } = {}
) {
  const auth = task({
    id: 1,
    title: "API authentication",
    status: "in_progress",
    project_id: 5,
    priority: 1,
  })
  const tokens = task({ id: 2, title: "Refresh tokens", status: "done" })
  const docs = task({ id: 3, title: "Write API docs", project_id: 5 })
  const domain = task({ id: 4, title: "Renew domain" })
  const stub = stubCanvasEditor(3, {
    items: [canvasItem(1, 1), canvasItem(2, 2)],
    tasks: [auth, tokens, docs, domain],
    projects: [backend],
    changes: options.changes,
  })
  return { ...stub, auth, tokens, docs, domain }
}

const card = (name: string) => screen.findByRole("article", { name })
const panel = () => screen.getByRole("complementary", { name: "Tasks" })

/** jsdom has no DataTransfer; a drag carries this one from start to drop. */
function dataTransfer() {
  const data = new Map<string, string>()
  return {
    get types() {
      return [...data.keys()]
    },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    dropEffect: "none",
    effectAllowed: "all",
  }
}

describe("canvas editor", () => {
  it("shows the canvas's task cards and lists the other tasks in the panel", async () => {
    setup()
    renderCanvasEditor()
    const auth = await card("API authentication")
    expect(within(auth).getByText("In progress")).toBeInTheDocument()
    expect(await within(auth).findByText("Backend")).toBeInTheDocument()
    // In the card's own line (its summary for screen readers far out,
    // #371, says it too; jsdom shows both).
    const meta = auth.querySelector<HTMLElement>(".canvas-card-meta")!
    expect(within(meta).getByText(/P1/)).toBeInTheDocument()
    const tokens = await card("Refresh tokens")
    expect(
      within(tokens).getByRole("button", { name: "Done: Refresh tokens" })
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      screen.getByRole("heading", { level: 1, name: "Launch" })
    ).toBeInTheDocument()

    const list = await within(panel()).findByRole("list", {
      name: "Tasks not on this canvas",
    })
    // Open tasks not on the canvas: the done one and the cards' tasks stay out.
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual([
      expect.stringContaining("Write API docs"),
      expect.stringContaining("Renew domain"),
    ])
  })

  it("adds a task with its button and saves the card 500 ms later", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await card("API authentication")
    await userEvent.click(
      await within(panel()).findByRole("button", {
        name: "Add to canvas: Write API docs",
      })
    )
    expect(await card("Write API docs")).toBeInTheDocument()
    expect(
      within(panel()).queryByText("Write API docs")
    ).not.toBeInTheDocument()
    expect(screen.getByText("Saving…")).toBeInTheDocument()
    await waitFor(() => expect(batches).toHaveLength(1))
    expect(batches[0]).toEqual({
      items: {
        create: [
          expect.objectContaining({
            kind: "task",
            task_id: 3,
            width: 240,
            height: 112,
            z: 3,
          }),
        ],
      },
    })
    expect(await screen.findByText("Saved")).toBeInTheDocument()
  })

  it("adds a task dropped from the panel", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    await card("API authentication")
    const transfer = dataTransfer()
    fireEvent.dragStart(
      (await within(panel()).findByText("Renew domain")).closest("li")!,
      { dataTransfer: transfer }
    )
    expect(transfer.types).toEqual([TASK_DRAG_TYPE])
    const pane = document.querySelector(".canvas-editor")!
    act(() => {
      fireEvent.dragOver(pane, { dataTransfer: transfer })
      fireEvent.drop(pane, {
        dataTransfer: transfer,
        clientX: 600,
        clientY: 400,
      })
    })
    expect(await card("Renew domain")).toBeInTheDocument()
    await waitFor(() => expect(batches).toHaveLength(1))
    expect(batches[0].items?.create?.[0]).toMatchObject({ task_id: 4 })
  })

  it("marks a task done from its card, as in Tasks", async () => {
    const { requests } = setup()
    renderCanvasEditor()
    const auth = await card("API authentication")
    await userEvent.click(
      within(auth).getByRole("button", { name: "Done: API authentication" })
    )
    await waitFor(() =>
      expect(
        within(auth).getByRole("button", { name: "Done: API authentication" })
      ).toHaveAttribute("aria-pressed", "true")
    )
    const patch = requests.find((r) => r.method === "PATCH")!
    expect(new URL(patch.url).pathname).toBe("/api/v1/tasks/1/status")
    expect(await patch.json()).toEqual({ status: "done" })
  })

  it("takes the selected card off the canvas; the task stays", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    const tokens = await card("Refresh tokens")
    // A click selects; d3-drag's mousedown needs a window jsdom's
    // userEvent does not give, so the click alone (spike-213 5).
    fireEvent.click(tokens)
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove from canvas" })
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "Refresh tokens" })
      ).not.toBeInTheDocument()
    )
    expect(
      screen.getByText(/Removed “Refresh tokens” from the canvas/)
    ).toBeInTheDocument()
    await waitFor(() => expect(batches).toEqual([{ items: { delete: [2] } }]))
  })

  it("takes selected cards off with Delete only when focus is on the canvas", async () => {
    const { batches } = setup()
    renderCanvasEditor("/canvas/3/tasks/1")
    const dialog = await screen.findByRole("dialog", {
      name: "API authentication",
    })
    const tokens = await screen.findByRole("article", {
      name: "Refresh tokens",
      hidden: true,
    })
    fireEvent.click(tokens)
    expect(await screen.findByText("1 card selected")).toBeInTheDocument()
    // Backspace in the details window leaves the card behind it alone.
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Close" }), {
      key: "Backspace",
    })
    fireEvent.keyDown(document.body, { key: "Delete" })
    // React Flow takes nodes off a tick after the key, not in the event.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(
      screen.getByRole("article", { name: "Refresh tokens", hidden: true })
    ).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    const node = (await card("Refresh tokens")).closest<HTMLElement>(
      ".react-flow__node"
    )!
    fireEvent.click(node)
    fireEvent.keyDown(node, { key: "Delete" })
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "Refresh tokens" })
      ).not.toBeInTheDocument()
    )
    await waitFor(() => expect(batches).toEqual([{ items: { delete: [2] } }]))
  })

  it("changes a card's width without dragging, within 200–480", async () => {
    const { batches } = setup()
    renderCanvasEditor()
    fireEvent.click(await card("Refresh tokens"))
    const width = await screen.findByRole("spinbutton", { name: "Width" })
    expect(width).toHaveValue(240)
    await userEvent.clear(width)
    await userEvent.type(width, "900{Enter}")
    expect(width).toHaveValue(480)
    await waitFor(() =>
      expect(batches).toEqual([{ items: { update: [{ id: 2, width: 480 }] } }])
    )
  })

  it("opens a card's details over the canvas and goes back to it", async () => {
    setup()
    const { router } = renderCanvasEditor()
    const auth = await card("API authentication")
    await userEvent.click(
      within(auth).getByRole("button", {
        name: "Open details: API authentication",
      })
    )
    expect(router.state.location.pathname).toBe("/canvas/3/tasks/1")
    const dialog = await screen.findByRole("dialog", {
      name: "API authentication",
    })
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/canvas/3")
    )
    // The editor stayed: no reload of the canvas for the details.
    expect(screen.getByRole("article", { name: "API authentication" }))
  })

  it("opens a task's details from its address", async () => {
    setup()
    renderCanvasEditor("/canvas/3/tasks/2")
    expect(
      await screen.findByRole("dialog", { name: "Refresh tokens" })
    ).toBeInTheDocument()
    // Under the modal details, the canvas is there but hidden from the
    // accessibility tree.
    expect(
      await screen.findByRole("article", {
        name: "Refresh tokens",
        hidden: true,
      })
    ).toBeInTheDocument()
  })

  it("says Not saved when a batch is refused, and asks before leaving", async () => {
    setup({
      changes: () => apiError(422, "validation_error", "Bad card"),
    })
    const { router } = renderCanvasEditor()
    await card("API authentication")
    await userEvent.click(
      await within(panel()).findByRole("button", {
        name: "Add to canvas: Write API docs",
      })
    )
    expect(await screen.findByText("Not saved")).toBeInTheDocument()
    // The server's reason is on screen, not only for screen readers.
    expect(screen.getByText("Bad card")).toBeVisible()
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument()

    // Opening and closing a task's details on the canvas is not leaving it.
    await userEvent.click(
      within(await card("API authentication")).getByRole("button", {
        name: "Open details: API authentication",
      })
    )
    expect(router.state.location.pathname).toBe("/canvas/3/tasks/1")
    await userEvent.click(
      within(
        await screen.findByRole("dialog", { name: "API authentication" })
      ).getByRole("button", { name: "Close" })
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/canvas/3")
    )

    await userEvent.click(
      screen.getByRole("link", { name: "Back to canvases" })
    )
    const ask = await screen.findByRole("alertdialog", {
      name: "Leave without saving?",
    })
    await userEvent.click(within(ask).getByRole("button", { name: "Stay" }))
    expect(router.state.location.pathname).toBe("/canvas/3")
    await userEvent.click(
      screen.getByRole("link", { name: "Back to canvases" })
    )
    await userEvent.click(
      within(
        await screen.findByRole("alertdialog", {
          name: "Leave without saving?",
        })
      ).getByRole("button", { name: "Leave" })
    )
    await waitFor(() => expect(router.state.location.pathname).toBe("/canvas"))
  })

  it("keeps unsaved task details guarded on the canvas's shared blocker", async () => {
    setup()
    const { router } = renderCanvasEditor("/canvas/3/tasks/1")
    const dialog = await screen.findByRole("dialog", {
      name: "API authentication",
    })
    const title = within(dialog).getByRole("textbox", { name: "Title" })
    await userEvent.type(title, " v2")
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }))
    const ask = await screen.findByRole("alertdialog", {
      name: "Discard changes?",
    })
    await userEvent.click(
      within(ask).getByRole("button", { name: "Keep editing" })
    )
    expect(router.state.location.pathname).toBe("/canvas/3/tasks/1")
    expect(title).toHaveValue("API authentication v2")
  })

  it("asks about the details only when both the canvas and the details are unsaved", async () => {
    setup({
      changes: () => apiError(422, "validation_error", "Bad card"),
    })
    const { router } = renderCanvasEditor()
    await card("API authentication")
    await userEvent.click(
      await within(panel()).findByRole("button", {
        name: "Add to canvas: Write API docs",
      })
    )
    expect(await screen.findByText("Not saved")).toBeInTheDocument()
    await userEvent.click(
      within(await card("API authentication")).getByRole("button", {
        name: "Open details: API authentication",
      })
    )
    const dialog = await screen.findByRole("dialog", {
      name: "API authentication",
    })
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Title" }),
      " v2"
    )
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }))
    const ask = await screen.findByRole("alertdialog", {
      name: "Discard changes?",
    })
    expect(
      screen.queryByRole("alertdialog", { name: "Leave without saving?" })
    ).not.toBeInTheDocument()
    await userEvent.click(within(ask).getByRole("button", { name: "Discard" }))
    // Back on the canvas, with no question about the canvas's own changes.
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/canvas/3")
    )
    expect(
      screen.queryByRole("alertdialog", { name: "Leave without saving?" })
    ).not.toBeInTheDocument()
    expect(screen.getByText("Not saved")).toBeInTheDocument()
  })

  it("drops the card of a task deleted elsewhere on the next reload", async () => {
    const { items } = setup()
    const { queryClient } = renderCanvasEditor()
    await card("Refresh tokens")
    // The task is deleted (the database removes its cards with it), and the
    // app reloads every ["tasks", …] query after a task write.
    items.splice(1, 1)
    await act(() => queryClient.invalidateQueries({ queryKey: ["tasks"] }))
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "Refresh tokens" })
      ).not.toBeInTheDocument()
    )
    expect(screen.getByRole("article", { name: "API authentication" }))
  })

  it("remembers where the user left the view", async () => {
    localStorage.setItem(
      "taskflow.canvas-viewport.3",
      JSON.stringify({ x: 0, y: 0, zoom: 2 })
    )
    setup()
    renderCanvasEditor()
    await card("API authentication")
    expect(
      screen.getByRole("button", { name: "Zoom 200%, reset to 100%" })
    ).toBeInTheDocument()
  })

  it("says Canvas not found for a canvas the server does not know", async () => {
    setup()
    renderCanvasEditor("/canvas/404")
    expect(
      await screen.findByRole("heading", { name: "Canvas not found" })
    ).toBeInTheDocument()
  })
})
