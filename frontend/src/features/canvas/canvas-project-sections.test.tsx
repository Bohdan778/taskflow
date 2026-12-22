/**
 * Project sections in the canvas editor (#219, spec 6.5): drawn with their
 * project's name, a card moved into one moves its task (with Undo), one
 * taken out never does, an archived project's section takes no card, a
 * card whose task went to another project says so, and the panel's Projects
 * tab adds a section and its open tasks. Dragging is checked in a real
 * browser; the drop logic is in project-sections.test.ts.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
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

const backend = project({ id: 4, name: "Backend", color: "#2563eb" })
const mobile = project({ id: 7, name: "Mobile" })
const old = project({ id: 5, name: "Old", status: "archived" })

/**
 * "Backend" (id 10, project 4) holds the card of task 1 (in Backend);
 * "Old" (id 11, archived project 5) is empty; "Gone" (id 12) is the section
 * of a deleted project. Task 2 (no project) and task 3 (in Mobile) lie in
 * no section.
 */
function setup(
  options: Parameters<typeof stubCanvasEditor>[1] extends infer O
    ? Partial<O>
    : never = {}
) {
  const stub = stubCanvasEditor(3, {
    items: [
      canvasSection(10, "stale name", {
        project_id: 4,
        width: 600,
        height: 300,
      }),
      canvasSection(11, "Old", {
        project_id: 5,
        y: 400,
        width: 300,
        height: 200,
      }),
      canvasSection(12, "Gone", { x: 400, y: 400, width: 300, height: 200 }),
      canvasItem(1, 1, { parent_id: 10, x: 40, y: 80 }),
      canvasItem(2, 2, { x: 700, y: 80 }),
      canvasItem(3, 3, { x: 700, y: 300 }),
    ],
    tasks: [
      task({ id: 1, title: "API authentication", project_id: 4 }),
      task({ id: 2, title: "Refresh tokens", project_id: null }),
      task({ id: 3, title: "Push alerts", project_id: 7 }),
      task({ id: 4, title: "Rate limits", project_id: 4 }),
      task({ id: 5, title: "Cache", project_id: 4, status: "in_progress" }),
      task({ id: 6, title: "Shipped", project_id: 4, status: "done" }),
    ],
    projects: [backend, mobile, old],
    ...options,
  })
  return stub
}

const card = (name: string) => screen.findByRole("article", { name })

function sent(batches: CanvasChanges[]) {
  return {
    create: batches.flatMap((b) => b.items?.create ?? []),
    update: batches.flatMap((b) => b.items?.update ?? []),
  }
}

async function moveWithMenu(title: string, target: string) {
  fireEvent.click(await card(title))
  await userEvent.click(
    await screen.findByRole("button", { name: "Move to section…" })
  )
  await userEvent.click(
    await screen.findByRole("menuitem", {
      name: target === "Backend" ? "Project section: Backend" : target,
    })
  )
}

describe("project sections", () => {
  it("draws a project section with its project's name, an archived one grey", async () => {
    setup()
    renderCanvasEditor()
    const section = await screen.findByRole("region", {
      name: "Project section: Backend",
    })
    expect(within(section).getByText("Project section")).toBeInTheDocument()
    expect(
      within(section).queryByRole("button", { name: /Rename/ })
    ).not.toBeInTheDocument()
    const archived = await screen.findByRole("region", {
      name: "Project section: Old",
    })
    expect(within(archived).getByText("Archived project")).toBeInTheDocument()
    expect(archived).toHaveAttribute("data-project", "archived")
    // A deleted project's section is a plain one, with the name it kept.
    expect(
      await screen.findByRole("region", { name: "Section: Gone" })
    ).toBeInTheDocument()
  })

  it("moves a card's task into the section's project, and Undo moves it back to none", async () => {
    const { batches, taskPatches } = setup()
    renderCanvasEditor()
    await moveWithMenu("Refresh tokens", "Backend")
    await waitFor(() =>
      expect(taskPatches).toEqual([{ taskId: 2, body: { project_id: 4 } }])
    )
    const notice = await screen.findByRole("region", { name: "Notice" })
    expect(notice).toHaveTextContent("Moved “Refresh tokens” to Backend.")
    await waitFor(() =>
      expect(sent(batches).update).toContainEqual(
        expect.objectContaining({ id: 2, parent_client_id: canvasClient(10) })
      )
    )
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    await waitFor(() =>
      expect(taskPatches.at(-1)).toEqual({
        taskId: 2,
        body: { project_id: null },
      })
    )
    // The card goes back where it lay, in no section.
    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 2)
          .at(-1)
      ).toMatchObject({
        id: 2,
        x: 700,
        y: 80,
        parent_client_id: null,
      })
    )
    expect(
      screen.queryByRole("region", { name: "Notice" })
    ).not.toBeInTheDocument()
  })

  it("Undo puts a card back in the section it came from", async () => {
    const { batches } = setup({
      items: [
        canvasSection(10, "Backend", { project_id: 4, width: 600 }),
        canvasSection(12, "Gone", { x: 0, y: 500, width: 600, height: 300 }),
        canvasItem(2, 2, { parent_id: 12, x: 40, y: 580 }),
      ],
    })
    renderCanvasEditor()
    await moveWithMenu("Refresh tokens", "Backend")
    const notice = await screen.findByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 2)
          .at(-1)
      ).toMatchObject({ x: 40, y: 580, parent_client_id: canvasClient(12) })
    )
  })

  it("Undo leaves a card that was moved on since where it is", async () => {
    const { batches, taskPatches } = setup()
    renderCanvasEditor()
    await moveWithMenu("Refresh tokens", "Backend")
    const notice = await screen.findByRole("region", { name: "Notice" })
    await waitFor(() => expect(taskPatches).toHaveLength(1))
    await moveWithMenu("Refresh tokens", "Gone")
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(taskPatches).toHaveLength(2))
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    expect(
      sent(batches)
        .update.filter((u) => u.id === 2)
        .at(-1)
    ).toMatchObject({ parent_client_id: canvasClient(12) })
  })

  it("Undo leaves a task moved to another project since", async () => {
    const stub = setup()
    const { queryClient } = renderCanvasEditor()
    await moveWithMenu("Refresh tokens", "Backend")
    const notice = await screen.findByRole("region", { name: "Notice" })
    await waitFor(() => expect(stub.taskPatches).toHaveLength(1))
    // Moved to Mobile in Tasks meanwhile.
    const moved = stub.tasks.find((t) => t.id === 2)!
    Object.assign(moved, {
      project_id: 7,
      updated_at: "2030-01-01T00:00:00Z",
    })
    await queryClient.refetchQueries({ queryKey: ["tasks"] })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "“Refresh tokens” was moved to another project since, so Undo leaves it there."
    )
    expect(stub.taskPatches).toHaveLength(1)
  })

  it("Undo puts the task back in the project it was in", async () => {
    const { taskPatches } = setup()
    renderCanvasEditor()
    await moveWithMenu("Push alerts", "Backend")
    const notice = await screen.findByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    await waitFor(() =>
      expect(taskPatches).toEqual([
        { taskId: 3, body: { project_id: 4 } },
        { taskId: 3, body: { project_id: 7 } },
      ])
    )
  })

  it("says so when the previous project was archived: the task stays", async () => {
    const { taskPatches } = setup({
      taskPatch: (_, body) =>
        body.project_id === 7
          ? apiError(409, "conflict", "Project is archived")
          : undefined,
    })
    renderCanvasEditor()
    await moveWithMenu("Push alerts", "Backend")
    const notice = await screen.findByRole("region", { name: "Notice" })
    await userEvent.click(within(notice).getByRole("button", { name: "Undo" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "“Mobile” is archived, so “Push alerts” stays in Backend."
    )
    expect(taskPatches).toHaveLength(2)
  })

  it("puts the card back when the move fails", async () => {
    const { batches } = setup({
      taskPatch: () => apiError(409, "conflict", "Project is archived"),
    })
    renderCanvasEditor()
    await moveWithMenu("Refresh tokens", "Backend")
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not move “Refresh tokens” to Backend"
    )
    await waitFor(() =>
      expect(
        sent(batches)
          .update.filter((u) => u.id === 2)
          .at(-1)
      ).toMatchObject({
        id: 2,
        x: 700,
        y: 80,
        parent_client_id: null,
      })
    )
    expect(
      screen.queryByRole("region", { name: "Notice" })
    ).not.toBeInTheDocument()
  })

  it("never changes the task of a card taken out of a project section", async () => {
    const { batches, taskPatches } = setup()
    renderCanvasEditor()
    await moveWithMenu("API authentication", "No section")
    await waitFor(() =>
      expect(sent(batches).update).toContainEqual(
        expect.objectContaining({ id: 1, parent_client_id: null })
      )
    )
    expect(taskPatches).toEqual([])
    expect(
      screen.queryByRole("region", { name: "Notice" })
    ).not.toBeInTheDocument()
  })

  it("offers no archived project's section for a card", async () => {
    setup()
    renderCanvasEditor()
    fireEvent.click(await card("Refresh tokens"))
    await userEvent.click(
      await screen.findByRole("button", { name: "Move to section…" })
    )
    const menu = await screen.findByRole("menu")
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.getAttribute("aria-label") ?? i.textContent)
    ).toEqual(["Project section: Backend", "Gone"])
  })

  it("marks a card whose task is in another project, and offers both ways out", async () => {
    const tasks = [task({ id: 1, title: "API authentication", project_id: 7 })]
    const { batches, taskPatches } = stubCanvasEditor(3, {
      items: [
        canvasSection(10, "Backend", { project_id: 4, width: 600 }),
        canvasItem(1, 1, { parent_id: 10, x: 40, y: 80 }),
      ],
      tasks,
      projects: [backend, mobile],
    })
    renderCanvasEditor()
    const article = await card("API authentication")
    expect(
      await within(article).findByText("In another project")
    ).toBeInTheDocument()
    await userEvent.click(
      within(article).getByRole("button", {
        name: "Move task back to Backend: API authentication",
      })
    )
    await waitFor(() =>
      expect(taskPatches).toEqual([{ taskId: 1, body: { project_id: 4 } }])
    )
    await waitFor(() =>
      expect(screen.queryByText("In another project")).not.toBeInTheDocument()
    )
    expect(batches).toEqual([])
  })

  it("takes a card in another project out of the section without changing the task", async () => {
    const { batches, taskPatches } = stubCanvasEditor(3, {
      items: [
        canvasSection(10, "Backend", { project_id: 4, width: 600 }),
        canvasItem(1, 1, { parent_id: 10, x: 40, y: 80 }),
      ],
      tasks: [task({ id: 1, title: "API authentication", project_id: 7 })],
      projects: [backend, mobile],
    })
    renderCanvasEditor()
    await userEvent.click(
      await within(await card("API authentication")).findByRole("button", {
        name: "Take card out of section: API authentication",
      })
    )
    await waitFor(() =>
      expect(sent(batches).update).toEqual([
        expect.objectContaining({ id: 1, parent_client_id: null }),
      ])
    )
    expect(taskPatches).toEqual([])
  })

  it("adds a project section from the Projects tab, then its open tasks", async () => {
    const { batches, taskPatches } = stubCanvasEditor(3, {
      items: [],
      tasks: [
        task({ id: 4, title: "Rate limits", project_id: 4 }),
        task({ id: 5, title: "Cache", project_id: 4, status: "in_progress" }),
        task({ id: 6, title: "Shipped", project_id: 4, status: "done" }),
      ],
      projects: [backend, old],
    })
    renderCanvasEditor()
    await userEvent.click(await screen.findByRole("tab", { name: "Projects" }))
    const list = await screen.findByRole("list", { name: "Active projects" })
    expect(within(list).getAllByRole("listitem")).toHaveLength(1)
    expect(
      within(list).getByText("2 open tasks not on the canvas")
    ).toBeInTheDocument()
    await userEvent.click(
      within(list).getByRole("button", {
        name: "Add project section: Backend",
      })
    )
    expect(
      await screen.findByRole("region", { name: "Project section: Backend" })
    ).toBeInTheDocument()
    const notice = await screen.findByRole("region", { name: "Notice" })
    await userEvent.click(
      within(notice).getByRole("button", { name: "Add 2 open tasks" })
    )
    expect(await card("Rate limits")).toBeInTheDocument()
    expect(await card("Cache")).toBeInTheDocument()
    await waitFor(() => expect(sent(batches).create).toHaveLength(3))
    const [section, ...cards] = sent(batches).create
    expect(section).toMatchObject({ kind: "section", project_id: 4 })
    expect(cards).toEqual([
      expect.objectContaining({
        task_id: 4,
        parent_client_id: section.client_id,
      }),
      expect.objectContaining({
        task_id: 5,
        parent_client_id: section.client_id,
      }),
    ])
    // The tasks are in the project already: nothing changes them.
    expect(taskPatches).toEqual([])
  })
})

describe("Add N open tasks, pressed later", () => {
  function stub() {
    return stubCanvasEditor(3, {
      items: [],
      tasks: [
        task({ id: 4, title: "Rate limits", project_id: 4 }),
        task({ id: 5, title: "Cache", project_id: 4, status: "in_progress" }),
      ],
      projects: [backend],
    })
  }

  async function addSection() {
    await userEvent.click(await screen.findByRole("tab", { name: "Projects" }))
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Add project section: Backend",
      })
    )
    return screen.findByRole("region", { name: "Notice" })
  }

  it("adds only the tasks still off the canvas", async () => {
    const { batches } = stub()
    renderCanvasEditor()
    const notice = await addSection()
    await userEvent.click(screen.getByRole("tab", { name: "Tasks" }))
    await userEvent.click(
      await screen.findByRole("button", { name: "Add to canvas: Rate limits" })
    )
    await userEvent.click(
      within(notice).getByRole("button", { name: "Add 2 open tasks" })
    )
    // Cache's card goes in the section under Rate limits, below the view
    // (only what is in view is drawn), so the batch sent says it was added.
    // (It used to show because an empty canvas fitted its view to what came
    // first, #356.)
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    expect(
      sent(batches)
        .create.filter((c) => c.kind === "task")
        .map((c) => (c.kind === "task" ? c.task_id : null))
    ).toEqual([4, 5])
  })

  it("adds nothing once the section is gone", async () => {
    const { batches } = stub()
    renderCanvasEditor()
    const notice = await addSection()
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove from canvas" })
    )
    await userEvent.click(
      within(notice).getByRole("button", { name: "Add 2 open tasks" })
    )
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The section of Backend is no longer on the canvas, so no tasks were added."
    )
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument())
    expect(sent(batches).create).toEqual([])
  })
})

function canvasClient(id: number) {
  return canvasItem(id, 0).client_id
}

describe("a project section while the projects load", () => {
  it("has no rename button", async () => {
    stubCanvasEditor(3, {
      items: [canvasSection(10, "Backend", { project_id: 4 })],
      tasks: [],
      projects: [],
    })
    renderCanvasEditor()
    const section = await screen.findByRole("region", {
      name: "Section: Backend",
    })
    expect(
      within(section).queryByRole("button", { name: /Rename/ })
    ).not.toBeInTheDocument()
  })
})
