import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  createMemoryRouter,
  RouterProvider,
  useParams,
  type InitialEntry,
} from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { TaskLink } from "@/features/tasks/task-card"
import { TaskDetailsSheet } from "@/features/tasks/task-details-sheet"
import { taskDetailsPath } from "@/features/tasks/task-details-route"
import { tokenStore } from "@/lib/auth/token-store"
import { json } from "@/test/render-app"
import { stubTasks, task } from "@/test/tasks"

// #214: the details open over any page at <page>/tasks/:taskId, as Canvas
// will at /canvas/:canvasId/tasks/:taskId. "/board/7" stands for such a
// page here, with a link to the task the way a canvas card would have one.
const PAGE = "/board/7"
const milk = task({ id: 5, title: "Buy milk" })

function Board() {
  const { boardId, taskId } = useParams()
  const page = `/board/${boardId}`
  return (
    <main id="main-content" tabIndex={-1}>
      <TaskLink task={milk} page={page} />
      <TaskDetailsSheet
        taskId={taskId}
        tz="Europe/Kyiv"
        projects={[]}
        page={page}
      />
    </main>
  )
}

function renderBoard(entry: InitialEntry = PAGE) {
  stubTasks([milk], {
    extra: { "GET /api/v1/tasks/5": () => json(200, milk) },
  })
  tokenStore.setToken("t")
  const router = createMemoryRouter(
    [
      { path: "/board/:boardId", element: <Board /> },
      { path: "/board/:boardId/tasks/:taskId", element: <Board /> },
      { path: "/elsewhere", element: <p>Elsewhere</p> },
    ],
    { initialEntries: [entry] }
  )
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  return router
}

async function openFromPage() {
  await userEvent.click(await screen.findByRole("link", { name: "Buy milk" }))
  return screen.findByRole("dialog", { name: "Buy milk" })
}

afterEach(() => {
  vi.restoreAllMocks()
  tokenStore.clearToken("logout")
})

describe("taskDetailsPath", () => {
  it("keeps the Tasks page's own address", () => {
    expect(taskDetailsPath("/tasks", 5)).toBe("/tasks/5")
  })

  it("puts the task under /tasks of any other page", () => {
    expect(taskDetailsPath("/canvas/3", 5)).toBe("/canvas/3/tasks/5")
  })
})

describe("task details over another page", () => {
  it("opens from the page's link at <page>/tasks/:taskId", async () => {
    const router = renderBoard()

    await openFromPage()

    expect(router.state.location.pathname).toBe("/board/7/tasks/5")
  })

  it("closes back to the page it opened from, focus on its link", async () => {
    const router = renderBoard()
    await openFromPage()

    await userEvent.keyboard("{Escape}")

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(router.state.location.pathname).toBe(PAGE)
    // Went back in history: Forward would reopen it, Back leaves the page.
    expect(router.state.historyAction).toBe("POP")
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Buy milk" })).toHaveFocus()
    )
  })

  it("closes a deep link to the page with its search", async () => {
    const router = renderBoard("/board/7/tasks/5?zoom=2")
    const panel = within(
      await screen.findByRole("dialog", { name: "Buy milk" })
    )

    await userEvent.click(panel.getByRole("button", { name: "Close" }))

    await waitFor(() => expect(router.state.location.pathname).toBe(PAGE))
    expect(router.state.location.search).toBe("?zoom=2")
    expect(router.state.historyAction).toBe("REPLACE")
  })

  it("does not lose unsaved changes on closing or leaving", async () => {
    const router = renderBoard()
    const panel = within(await openFromPage())
    await userEvent.type(panel.getByLabelText("Title"), " today")

    await userEvent.keyboard("{Escape}")
    await userEvent.click(
      within(
        await screen.findByRole("alertdialog", { name: "Discard changes?" })
      ).getByRole("button", { name: "Keep editing" })
    )
    expect(router.state.location.pathname).toBe("/board/7/tasks/5")
    expect(panel.getByLabelText("Title")).toHaveValue("Buy milk today")

    await act(() => router.navigate("/elsewhere"))
    await userEvent.click(
      within(
        await screen.findByRole("alertdialog", { name: "Discard changes?" })
      ).getByRole("button", { name: "Discard" })
    )

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/elsewhere")
    )
  })

  it("guards unsaved changes after moving to the same task on another page", async () => {
    const router = renderBoard("/board/7/tasks/5")
    const panel = within(
      await screen.findByRole("dialog", { name: "Buy milk" })
    )
    // Same route, same task: the panel and its form stay mounted.
    await act(() => router.navigate("/board/8/tasks/5"))
    await userEvent.type(panel.getByLabelText("Title"), " today")

    await act(() => router.navigate("/elsewhere"))

    expect(
      await screen.findByRole("alertdialog", { name: "Discard changes?" })
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/board/8/tasks/5")
  })

  it("says a missing task is not found and goes back to the page", async () => {
    const router = renderBoard("/board/7/tasks/abc")
    const panel = within(
      await screen.findByRole("dialog", { name: "Task not found" })
    )

    await userEvent.click(panel.getByRole("button", { name: "Back" }))

    await waitFor(() => expect(router.state.location.pathname).toBe(PAGE))
  })
})
