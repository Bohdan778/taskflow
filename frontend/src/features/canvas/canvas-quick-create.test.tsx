/**
 * Quick Create in the canvas editor (#220, spec 6.4): a double click on the
 * empty canvas or the Task tool (K) opens a title field there; Enter
 * creates the task and its card, in the project of the project section
 * under it; Escape cancels; a failed create keeps the field and its text.
 * Where the card lands is in quick-create.test.ts.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CanvasChanges } from "@/features/canvas/api"
import { storeViewport } from "@/features/canvas/viewport"
import { tokenStore } from "@/lib/auth/token-store"
import {
  canvasItem,
  canvasSection,
  renderCanvasEditor,
  stubCanvasEditor,
} from "@/test/canvas"
import { stubReactFlowGeometry } from "@/test/react-flow"
import { apiError, json } from "@/test/render-app"
import { allowSlowBoardRenders, project, task } from "@/test/tasks"

allowSlowBoardRenders()

let restore: () => void
beforeEach(() => {
  restore = stubReactFlowGeometry()
  // No pan and no zoom: a point on the screen is the same point of the
  // canvas (jsdom puts the pane at 0, 0).
  storeViewport(3, { x: 0, y: 0, zoom: 1 })
})
afterEach(() => {
  restore()
  vi.restoreAllMocks()
  localStorage.clear()
  tokenStore.clearToken("logout")
})

const backend = project({ id: 4, name: "Backend" })
const old = project({ id: 5, name: "Old", status: "archived" })

/**
 * The Backend project's section (id 10) at 0, 0, 600 x 400; task 1's card
 * lies in no section, to the right of it; the archived Old project's
 * section (id 11) lies under the card, at 650, 300.
 */
function setup(
  options: Pick<
    Parameters<typeof stubCanvasEditor>[1],
    "taskCreate" | "board" | "projectList" | "taskDelete"
  > = {}
) {
  return stubCanvasEditor(3, {
    items: [
      canvasSection(10, "Backend", {
        project_id: 4,
        width: 600,
        height: 400,
      }),
      canvasItem(1, 1, { x: 700, y: 40 }),
      canvasSection(11, "Old", {
        project_id: 5,
        x: 650,
        y: 300,
        width: 500,
        height: 400,
      }),
    ],
    tasks: [task({ id: 1, title: "API authentication" })],
    projects: [backend, old],
    ...options,
  })
}

const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!
const flowPane = () => document.querySelector<HTMLElement>(".react-flow__pane")!
const field = () => screen.findByRole("textbox", { name: "New task title" })

/** Every item created, all batches together. */
const created = (batches: CanvasChanges[]) =>
  batches.flatMap((b) => b.items?.create ?? [])

describe("Quick Create on the canvas", () => {
  it("creates a task and its card where the empty canvas was double-clicked", async () => {
    const { batches, taskCreates } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    const input = await field()
    expect(input).toHaveFocus()
    expect(screen.getByText(/Enter to create/)).toBeInTheDocument()
    expect(screen.queryByText(/In Backend/)).not.toBeInTheDocument()
    await userEvent.type(input, "  Renew domain  {Enter}")
    expect(
      await screen.findByRole("article", { name: "Renew domain" })
    ).toBeInTheDocument()
    expect(taskCreates).toEqual([{ title: "Renew domain", priority: 3 }])
    expect(screen.getByRole("region", { name: "Notice" })).toHaveTextContent(
      "Created “Renew domain”."
    )
    expect(
      screen.queryByRole("textbox", { name: "New task title" })
    ).not.toBeInTheDocument()
    expect(screen.getByText("1 card selected")).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    // Centred on the point, in no section.
    expect(created(batches)).toEqual([
      expect.objectContaining({
        kind: "task",
        task_id: 900,
        x: 180,
        y: 594,
        width: 240,
        height: 112,
      }),
    ])
    expect(created(batches)[0]).not.toHaveProperty("parent_client_id")
  })

  it("makes the task in the project of the project section double-clicked", async () => {
    const { batches, taskCreates } = setup()
    renderCanvasEditor()
    await screen.findByRole("region", { name: "Project section: Backend" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 200 })
    const input = await field()
    expect(screen.getByText(/In Backend\./)).toBeInTheDocument()
    await userEvent.type(input, "Rate limits{Enter}")
    expect(
      await screen.findByRole("article", { name: "Rate limits" })
    ).toBeInTheDocument()
    expect(taskCreates).toEqual([
      { title: "Rate limits", priority: 3, project_id: 4 },
    ])
    expect(screen.getByRole("region", { name: "Notice" })).toHaveTextContent(
      "Created “Rate limits” in Backend."
    )
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    const sectionId = "00000000-0000-4000-8000-000000000010"
    expect(created(batches)).toEqual([
      expect.objectContaining({ task_id: 900, parent_client_id: sectionId }),
    ])
  })

  it("puts neither the task nor its card in an archived project's section", async () => {
    const { batches, taskCreates } = setup()
    renderCanvasEditor()
    await screen.findByRole("region", { name: "Project section: Old" })
    fireEvent.doubleClick(flowPane(), { clientX: 900, clientY: 500 })
    const input = await field()
    expect(screen.queryByText(/In Old/)).not.toBeInTheDocument()
    await userEvent.type(input, "Old idea{Enter}")
    expect(
      await screen.findByRole("article", { name: "Old idea" })
    ).toBeInTheDocument()
    expect(taskCreates).toEqual([{ title: "Old idea", priority: 3 }])
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    expect(created(batches)).toEqual([
      expect.objectContaining({ task_id: 900 }),
    ])
    expect(created(batches)[0]).not.toHaveProperty("parent_client_id")
  })

  it("does not open in a project section while the projects are not loaded", async () => {
    const { taskCreates } = setup({
      // Never answers: the list stays loading.
      projectList: () => new Promise<Response>(() => {}),
    })
    renderCanvasEditor()
    await screen.findByRole("region", { name: "Section: Backend" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 200 })
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The projects are still loading."
    )
    expect(
      screen.queryByRole("textbox", { name: "New task title" })
    ).not.toBeInTheDocument()
    // Outside project sections it works.
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    expect(await field()).toBeInTheDocument()
    expect(taskCreates).toEqual([])
  })

  it("does not open on a double click on a card: that opens its details", async () => {
    setup()
    renderCanvasEditor()
    const card = await screen.findByRole("article", {
      name: "API authentication",
    })
    fireEvent.doubleClick(card)
    expect(
      screen.queryByRole("textbox", { name: "New task title" })
    ).not.toBeInTheDocument()
  })

  it("picks the Task tool with K; a click opens the field and puts the tool away", async () => {
    setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    const tool = screen.getByRole("button", { name: "Task" })
    expect(tool).toHaveAttribute("aria-keyshortcuts", "K")
    fireEvent.keyDown(pane(), { key: "k" })
    expect(tool).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByText(/Click where the new task goes/)).toBeVisible()
    fireEvent.pointerDown(
      screen.getByText(/Click where the new task goes/).parentElement!,
      { button: 0, clientX: 300, clientY: 650 }
    )
    expect(await field()).toHaveFocus()
    expect(tool).toHaveAttribute("aria-pressed", "false")
  })

  it("opens the field in the middle of the view with Enter while the Task tool is on", async () => {
    setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    await userEvent.click(screen.getByRole("button", { name: "Task" }))
    fireEvent.keyDown(pane(), { key: "Escape" })
    expect(screen.getByRole("button", { name: "Task" })).toHaveAttribute(
      "aria-pressed",
      "false"
    )
    fireEvent.keyDown(pane(), { key: "K" })
    fireEvent.keyDown(pane(), { key: "Enter" })
    expect(await field()).toHaveFocus()
  })

  it("cancels with Escape: no task, no card", async () => {
    const { batches, taskCreates } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    await userEvent.type(await field(), "Not this one{Escape}")
    expect(
      screen.queryByRole("textbox", { name: "New task title" })
    ).not.toBeInTheDocument()
    expect(pane()).toHaveFocus()
    expect(taskCreates).toEqual([])
    expect(batches).toEqual([])
  })

  it("closes an empty field when it loses the focus, and keeps one with text", async () => {
    setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    fireEvent.blur(await field())
    expect(
      screen.queryByRole("textbox", { name: "New task title" })
    ).not.toBeInTheDocument()
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    await userEvent.type(await field(), "Draft")
    fireEvent.blur(await field())
    expect(await field()).toHaveValue("Draft")
  })

  it("moves an open field to a new double click with its text", async () => {
    setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    await userEvent.type(await field(), "Rate limits")
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 200 })
    expect(await field()).toHaveValue("Rate limits")
    expect(screen.getByText(/In Backend\./)).toBeInTheDocument()
  })

  it("does nothing on Enter with an empty title", async () => {
    const { taskCreates } = setup()
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    await userEvent.type(await field(), "   {Enter}")
    expect(await field()).toHaveFocus()
    expect(taskCreates).toEqual([])
  })

  it("adds the card without waiting for the tasks to reload", async () => {
    let calls = 0
    let release: () => void = () => {}
    const reloaded = new Promise<void>((resolve) => (release = resolve))
    setup({
      // The first load answers; the reload after the create waits.
      board: async (tasks) => {
        calls += 1
        if (calls > 1) await reloaded
        return json(200, tasks)
      },
    })
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    await userEvent.type(await field(), "Renew domain{Enter}")
    expect(
      await screen.findByRole("article", { name: "Renew domain" })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("textbox", { name: "New task title" })
    ).not.toBeInTheDocument()
    expect(calls).toBe(2)
    release()
    // The card's batch goes out before the next test's stubs are in.
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
  })

  it("waits while the task is being created: Escape, blur and a new double click change nothing", async () => {
    let answer: (response: Response) => void = () => {}
    const { taskCreates, tasks } = setup({
      taskCreate: () => new Promise<Response>((resolve) => (answer = resolve)),
    })
    renderCanvasEditor()
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    const input = await field()
    await userEvent.type(input, "Renew domain{Enter}")
    expect(await screen.findByText("Creating…")).toBeInTheDocument()
    const form = screen.getByRole("form", { name: "New task" })
    const place = form.style.transform
    fireEvent.keyDown(input, { key: "Escape" })
    fireEvent.blur(input)
    fireEvent.doubleClick(flowPane(), { clientX: 900, clientY: 100 })
    expect(await field()).toHaveValue("Renew domain")
    expect(screen.getByRole("form", { name: "New task" }).style.transform).toBe(
      place
    )
    // As the server would: the task is on the board from now on.
    const made = task({ id: 900, title: "Renew domain", project_id: null })
    tasks.push(made)
    answer(json(201, made))
    expect(
      await screen.findByRole("article", { name: "Renew domain" })
    ).toBeInTheDocument()
    expect(taskCreates).toHaveLength(1)
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
  })

  it("keeps the canvas's keys out of the field", async () => {
    setup()
    renderCanvasEditor()
    const card = await screen.findByRole("article", {
      name: "API authentication",
    })
    fireEvent.click(card.closest<HTMLElement>(".react-flow__node")!)
    expect(await screen.findByText("1 card selected")).toBeInTheDocument()
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    const input = await field()
    await userEvent.type(input, "kfv{Backspace}{Delete}")
    expect(input).toHaveValue("kf")
    expect(screen.getByRole("button", { name: "Select" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    expect(
      screen.getByRole("article", { name: "API authentication" })
    ).toBeInTheDocument()
  })

  /** Double-clicks outside sections and creates "Renew domain". */
  async function createOne() {
    await screen.findByRole("article", { name: "API authentication" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 650 })
    await userEvent.type(await field(), "Renew domain{Enter}")
    expect(
      await screen.findByRole("article", { name: "Renew domain" })
    ).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
  }

  it("undoes a Quick Create from the notice: the task and its card go", async () => {
    const { taskDeletes, tasks, items } = setup()
    renderCanvasEditor()
    await createOne()
    const notice = screen.getByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "Renew domain" })
      ).not.toBeInTheDocument()
    )
    expect(taskDeletes).toEqual([900])
    expect(tasks.map((t) => t.id)).toEqual([1])
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    expect(items.some((i) => i.task_id === 900)).toBe(false)
    expect(
      screen.queryByRole("region", { name: "Notice" })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("article", { name: "API authentication" })
    ).toBeInTheDocument()
  })

  it("leaves a task changed since alone: Undo deletes nothing", async () => {
    const { taskDeletes } = setup()
    renderCanvasEditor()
    await createOne()
    // Marked done from its card: the task is not the one Quick Create made.
    const card = screen.getByRole("article", { name: "Renew domain" })
    const done = within(card).getByRole("button", {
      name: "Done: Renew domain",
    })
    await userEvent.click(done)
    await waitFor(() => expect(done).toHaveAttribute("aria-pressed", "true"))
    const notice = screen.getByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "“Renew domain” was changed since, so Undo leaves it."
    )
    expect(taskDeletes).toEqual([])
    expect(
      screen.getByRole("article", { name: "Renew domain" })
    ).toBeInTheDocument()
  })

  it("keeps the task and its card when the delete fails", async () => {
    const { taskDeletes } = setup({
      taskDelete: () => apiError(500, "server_error", "Boom"),
    })
    renderCanvasEditor()
    await createOne()
    const notice = screen.getByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not undo “Renew domain”"
    )
    expect(taskDeletes).toEqual([900])
    expect(
      screen.getByRole("article", { name: "Renew domain" })
    ).toBeInTheDocument()
  })

  it("keeps the field and its text when the create fails, and tries again on Enter", async () => {
    let refuse = true
    let projectLoads = 0
    const { batches, taskCreates } = setup({
      taskCreate: () =>
        refuse ? apiError(409, "conflict", "Project is archived") : undefined,
      projectList: () => {
        projectLoads += 1
        return json(200, [backend, old])
      },
    })
    renderCanvasEditor()
    await screen.findByRole("region", { name: "Project section: Backend" })
    fireEvent.doubleClick(flowPane(), { clientX: 300, clientY: 200 })
    const input = await field()
    await userEvent.type(input, "Rate limits{Enter}")
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent(/Could not create the task/)
    expect(alert).toHaveTextContent(/Project is archived/)
    expect(input).toHaveValue("Rate limits")
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute("aria-invalid", "true")
    expect(batches).toEqual([])
    // The project may have been archived: its list loads again.
    await waitFor(() => expect(projectLoads).toBe(2))
    refuse = false
    await userEvent.keyboard("{Enter}")
    expect(
      await screen.findByRole("article", { name: "Rate limits" })
    ).toBeInTheDocument()
    expect(taskCreates).toHaveLength(2)
    expect(within(document.body).queryByRole("alert")).not.toBeInTheDocument()
  })
})
