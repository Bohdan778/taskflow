import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import { focusManager } from "@tanstack/react-query"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Task } from "@/features/tasks/board"
import { apiError, json, renderApp, type Handler } from "@/test/render-app"
import {
  allowSlowBoardRenders,
  project,
  renderTasks,
  stubTasks,
  task,
} from "@/test/tasks"

allowSlowBoardRenders()

const work = project({ id: 2, name: "Work" })
const old = project({ id: 3, name: "Old stuff", status: "archived" })
const other = project({ id: 4, name: "Other archived", status: "archived" })

/**
 * A server with these tasks: GET /tasks and GET /tasks/{id} read them,
 * PATCH /tasks/{id} and /tasks/{id}/status change them and DELETE
 * /tasks/{id} removes one, unless a test gives its own answer. Returns the
 * recorded requests.
 */
function serve(
  tasks: Task[],
  answers: { patch?: Handler; status?: Handler; delete?: Handler } = {}
) {
  const find = (request: Request) =>
    tasks.findIndex((t) => request.url.includes(`/tasks/${t.id}`))
  const save = async (request: Request) => {
    const index = find(request)
    if (index < 0) return apiError(404, "not_found", "Task not found")
    const body = (await request.json()) as Partial<Task>
    tasks[index] = {
      ...tasks[index],
      ...body,
      ...(body.status === "done" && {
        completed_at: "2026-12-06T12:00:00Z",
      }),
    }
    return json(200, tasks[index])
  }
  const remove = (request: Request) => {
    const index = find(request)
    if (index < 0) return apiError(404, "not_found", "Task not found")
    tasks.splice(index, 1)
    return new Response(null, { status: 204 })
  }
  const handlers = Object.fromEntries(
    tasks.flatMap((t) => [
      [
        `GET /api/v1/tasks/${t.id}`,
        (request: Request) => {
          const index = find(request)
          return index < 0
            ? apiError(404, "not_found", "Task not found")
            : json(200, tasks[index])
        },
      ],
      [`PATCH /api/v1/tasks/${t.id}`, answers.patch ?? save],
      [`PATCH /api/v1/tasks/${t.id}/status`, answers.status ?? save],
      [`DELETE /api/v1/tasks/${t.id}`, answers.delete ?? remove],
    ])
  )
  return stubTasks(tasks, { projects: [work, old, other], extra: handlers })
}

function milk(overrides: Partial<Task> = {}) {
  return task({
    id: 5,
    title: "Buy milk",
    description: "2 litres",
    priority: 2,
    due_at: "2026-12-10T08:00:00Z",
    estimated_duration: 90,
    project_id: 2,
    ...overrides,
  })
}

async function openFromBoard(title = "Buy milk") {
  await userEvent.click(await screen.findByRole("link", { name: title }))
  return screen.findByRole("dialog", { name: title })
}

function lastBody(requests: Request[], method: string, path: string) {
  const request = requests.findLast(
    (r) => r.method === method && new URL(r.url).pathname === path
  )
  return request?.json()
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("task details panel", () => {
  it("opens from a card over the board, with every field of the task", async () => {
    serve([milk()])
    const { router } = renderTasks("?priority=2")

    const panel = await openFromBoard()

    expect(router.state.location.pathname).toBe("/tasks/5")
    expect(router.state.location.search).toBe("?priority=2")
    const form = within(panel)
    expect(form.getByLabelText("Title")).toHaveValue("Buy milk")
    expect(form.getByLabelText("Description")).toHaveValue("2 litres")
    expect(form.getByLabelText("Status")).toHaveValue("todo")
    expect(form.getByLabelText("Priority")).toHaveValue("2")
    // Kyiv, the user's timezone in the stubbed settings.
    expect(form.getByLabelText("Deadline")).toHaveValue("2026-12-10T10:00")
    expect(form.getByLabelText("Project")).toHaveValue("2")
    expect(form.getByLabelText("Estimate (minutes)")).toHaveValue("90")
    expect(form.getByText("1 h 30 min")).toBeInTheDocument()
    // The board stays behind the panel.
    expect(
      screen.getByRole("heading", { level: 1, name: "Tasks", hidden: true })
    ).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe("Buy milk · TaskFlow"))
  })

  it("opens from a deep link over the list", async () => {
    serve([milk()])
    renderApp("/tasks/5?view=list", { token: "t" })

    const panel = await screen.findByRole("dialog", { name: "Buy milk" })

    expect(within(panel).getByLabelText("Title")).toHaveValue("Buy milk")
    expect(
      screen.getByRole("table", { name: "Tasks", hidden: true })
    ).toBeInTheDocument()
  })

  it("does not point the estimate at a missing description", async () => {
    serve([milk()])
    renderTasks()
    const panel = await openFromBoard()
    const estimate = within(panel).getByLabelText("Estimate (minutes)")
    // A whole number of minutes: the estimate points at its duration.
    expect(estimate).toHaveAccessibleDescription("1 h 30 min")

    await userEvent.clear(estimate)
    await userEvent.type(estimate, "1.5")

    const ids = estimate.getAttribute("aria-describedby")?.split(" ") ?? []
    for (const id of ids) {
      expect(document.getElementById(id), id).not.toBeNull()
    }
  })

  it("saves only the edited fields and shows them on the board", async () => {
    const { requests } = serve([milk()])
    renderTasks()
    const panel = within(await openFromBoard())
    const title = panel.getByLabelText("Title")

    await userEvent.clear(title)
    await userEvent.type(title, "Buy oat milk")
    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))

    expect(await panel.findByText("Changes saved")).toBeInTheDocument()
    expect(await lastBody(requests, "PATCH", "/api/v1/tasks/5")).toEqual({
      title: "Buy oat milk",
    })
    expect(panel.getByRole("button", { name: "Save changes" })).toHaveAttribute(
      "aria-disabled",
      "true"
    )
    expect(
      await screen.findByRole("link", { name: "Buy oat milk", hidden: true })
    ).toBeInTheDocument()
  })

  it("clears the deadline with its Clear button", async () => {
    const { requests } = serve([milk()])
    renderTasks()
    const panel = within(await openFromBoard())

    await userEvent.click(panel.getByRole("button", { name: "Clear deadline" }))
    expect(panel.getByLabelText("Deadline")).toHaveValue("")
    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))

    expect(await panel.findByText("Changes saved")).toBeInTheDocument()
    expect(await lastBody(requests, "PATCH", "/api/v1/tasks/5")).toEqual({
      due_at: null,
    })
  })

  it("keeps keyboard focus on Save after saving", async () => {
    serve([milk()])
    renderTasks()
    const panel = within(await openFromBoard())
    await userEvent.type(panel.getByLabelText("Title"), " today")
    const save = panel.getByRole("button", { name: "Save changes" })

    save.focus()
    await userEvent.keyboard("{Enter}")
    await panel.findByText("Changes saved")

    // aria-disabled, not disabled: a disabled button drops focus to <body>.
    expect(save).toHaveAttribute("aria-disabled", "true")
    expect(save).not.toHaveAttribute("disabled")
    expect(save).toHaveFocus()
  })

  // In a browser Enter in a field submits the form even while Save is
  // aria-disabled (jsdom does not do this implicit submission, so the test
  // submits the form itself).
  it("sends a save once when the form is submitted again while it runs", async () => {
    let answer: (response: Response) => void = () => {}
    const tasks = [milk()]
    const { requests } = serve(tasks, {
      patch: () => new Promise<Response>((resolve) => (answer = resolve)),
    })
    renderTasks()
    const panel = within(await openFromBoard())
    const title = panel.getByLabelText("Title")
    await userEvent.type(title, " today")
    fireEvent.submit(title.closest("form")!)
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(1)
    )

    fireEvent.submit(title.closest("form")!)
    tasks[0] = milk({ title: "Buy milk today" })
    await act(async () => answer(json(200, tasks[0])))
    await panel.findByText("Changes saved")

    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(1)
  })

  it("does not load the task again after saving it", async () => {
    const { requests } = serve([milk()])
    renderTasks()
    const panel = within(await openFromBoard())
    await userEvent.type(panel.getByLabelText("Title"), " today")
    const before = requests.length

    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))
    await panel.findByText("Changes saved")
    // The board reloads for the positions; the task came back with the PATCH.
    await waitFor(() =>
      expect(
        requests
          .slice(before)
          .some((r) => new URL(r.url).pathname === "/api/v1/tasks")
      ).toBe(true)
    )

    expect(
      requests
        .slice(before)
        .filter(
          (r) =>
            r.method === "GET" && new URL(r.url).pathname === "/api/v1/tasks/5"
        )
    ).toHaveLength(0)
  })

  it("keeps what was typed while a save was on its way", async () => {
    let answer: (response: Response) => void = () => {}
    const tasks = [milk()]
    const { requests } = serve(tasks, {
      patch: () => new Promise<Response>((resolve) => (answer = resolve)),
    })
    renderTasks()
    const panel = within(await openFromBoard())
    const title = panel.getByLabelText("Title")
    await userEvent.type(title, " today")
    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))
    await waitFor(() =>
      expect(requests.some((r) => r.method === "PATCH")).toBe(true)
    )

    await userEvent.type(panel.getByLabelText("Description"), ", skimmed")
    // The server now has the saved title; the reload after the save reads it.
    tasks[0] = milk({ title: "Buy milk today" })
    await act(async () => answer(json(200, tasks[0])))

    expect(await panel.findByText("Changes saved")).toBeInTheDocument()
    expect(panel.getByLabelText("Title")).toHaveValue("Buy milk today")
    expect(panel.getByLabelText("Description")).toHaveValue("2 litres, skimmed")
    expect(
      panel.getByRole("button", { name: "Save changes" })
    ).not.toHaveAttribute("aria-disabled", "true")
  })

  it("marks the task done without leaving it", async () => {
    const { requests } = serve([milk()])
    const { router } = renderTasks()
    const panel = within(await openFromBoard())

    await userEvent.click(panel.getByRole("button", { name: "Mark as done" }))

    expect(
      await panel.findByRole("button", { name: "Mark as not done" })
    ).toBeInTheDocument()
    expect(await lastBody(requests, "PATCH", "/api/v1/tasks/5/status")).toEqual(
      { status: "done" }
    )
    expect(router.state.location.pathname).toBe("/tasks/5")
    expect(panel.getByLabelText("Status")).toHaveValue("done")
    const done = screen.getByRole("region", { name: "Done", hidden: true })
    await waitFor(() =>
      expect(
        within(done).getByRole("link", { name: "Buy milk", hidden: true })
      ).toBeInTheDocument()
    )
  })

  it("says so when the task does not exist, and goes back to the board", async () => {
    stubTasks([milk()], {
      extra: {
        "GET /api/v1/tasks/99": () =>
          apiError(404, "not_found", "Task not found"),
      },
    })
    const { router } = renderApp("/tasks/99", { token: "t" })

    const panel = within(
      await screen.findByRole("dialog", { name: "Task not found" })
    )
    await userEvent.click(panel.getByRole("button", { name: "Back to tasks" }))

    await waitFor(() => expect(router.state.location.pathname).toBe("/tasks"))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("keeps saying the task does not exist while it reloads on return to the tab", async () => {
    let calls = 0
    stubTasks([milk()], {
      extra: {
        "GET /api/v1/tasks/99": () => {
          calls += 1
          return calls === 1
            ? apiError(404, "not_found", "Task not found")
            : new Promise<Response>(() => {})
        },
      },
    })
    renderApp("/tasks/99", { token: "t" })
    const panel = await screen.findByRole("dialog", { name: "Task not found" })

    try {
      act(() => {
        focusManager.setFocused(false)
        focusManager.setFocused(true)
      })
      await waitFor(() => expect(calls).toBe(2))

      expect(panel).toHaveAccessibleName("Task not found")
      expect(panel.querySelector('[aria-busy="true"]')).toBeNull()
    } finally {
      focusManager.setFocused(undefined)
    }
  })

  describe("when the task does not load", () => {
    /**
     * Buy milk's own GET fails once; each retry then waits until the test
     * answers it. The board has Buy milk unless `board` says otherwise.
     */
    function failOnce(board: Task[] = [milk()]) {
      let calls = 0
      let answer: (response: Response) => void = () => {}
      stubTasks(board, {
        projects: [work],
        extra: {
          "GET /api/v1/tasks/5": () => {
            calls += 1
            if (calls === 1) {
              return apiError(500, "internal_error", "Server error")
            }
            return new Promise<Response>((resolve) => {
              answer = resolve
            })
          },
        },
      })
      return {
        retried: () => calls === 2,
        answer: (response: Response) => act(() => answer(response)),
      }
    }

    /** Opens Buy milk from the board, fails its load and clicks Try again. */
    async function retryFromBoard() {
      const server = failOnce()
      renderTasks()
      await userEvent.click(
        await screen.findByRole("link", { name: "Buy milk" })
      )
      const panel = await screen.findByRole("dialog", {
        name: "Could not load the task",
      })
      await userEvent.click(
        within(panel).getByRole("button", { name: "Try again" })
      )
      await waitFor(() => expect(server.retried()).toBe(true))
      return { server, panel }
    }

    it("keeps the error and a waiting Try again while it retries, not the board's copy", async () => {
      const { panel } = await retryFromBoard()

      expect(panel).toHaveAccessibleName("Could not load the task")
      const retry = within(panel).getByRole("button", { name: "Try again" })
      expect(retry).toHaveFocus()
      expect(retry).toHaveAttribute("aria-disabled", "true")
      expect(within(panel).queryByLabelText("Title")).not.toBeInTheDocument()
      expect(within(panel).getByRole("status")).toHaveTextContent("Retrying…")
    })

    it("keeps the error while it retries a task the board does not have", async () => {
      // No copy on the board, so no placeholder: the loading skeleton must
      // not stand in for the error either.
      const server = failOnce([])
      renderApp("/tasks/5", { token: "t" })
      const panel = await screen.findByRole("dialog", {
        name: "Could not load the task",
      })
      await userEvent.click(
        within(panel).getByRole("button", { name: "Try again" })
      )
      await waitFor(() => expect(server.retried()).toBe(true))

      expect(panel).toHaveAccessibleName("Could not load the task")
      const retry = within(panel).getByRole("button", { name: "Try again" })
      expect(retry).toHaveFocus()
      expect(retry).toHaveAttribute("aria-disabled", "true")
      expect(panel.querySelector('[aria-busy="true"]')).toBeNull()
    })

    it("says so when Try again fails too", async () => {
      const { server, panel } = await retryFromBoard()

      await server.answer(apiError(500, "internal_error", "Still down"))

      expect(
        await within(panel).findByText("Try again failed: Still down")
      ).toBeInTheDocument()
      const retry = within(panel).getByRole("button", { name: "Try again" })
      expect(retry).toHaveFocus()
      expect(retry).toHaveAttribute("aria-disabled", "false")
      expect(within(panel).queryByLabelText("Title")).not.toBeInTheDocument()
    })

    it("shows the task once Try again loads it", async () => {
      const { server } = await retryFromBoard()

      await server.answer(json(200, milk({ title: "Buy oat milk" })))

      const panel = await screen.findByRole("dialog", { name: "Buy oat milk" })
      expect(within(panel).getByLabelText("Title")).toHaveValue("Buy oat milk")
    })
  })

  it("shows a deadline the server refuses at the deadline field", async () => {
    serve([milk({ start_at: "2026-12-09T08:00:00Z" })], {
      patch: () =>
        apiError(422, "validation_error", "start_at must not be after due_at"),
    })
    renderTasks()
    const panel = within(await openFromBoard())
    const deadline = panel.getByLabelText("Deadline")

    await userEvent.clear(deadline)
    await userEvent.type(deadline, "2026-12-08T10:00")
    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))

    expect(await panel.findByText(/before the task's start/)).toBeVisible()
    expect(deadline).toHaveAttribute("aria-invalid", "true")
    expect(deadline).toHaveValue("2026-12-08T10:00")
  })

  describe("description limit (#253)", () => {
    async function pasteDescription(text: string) {
      const panel = within(await openFromBoard())
      const description = panel.getByLabelText("Description")
      await userEvent.clear(description)
      await userEvent.click(description)
      await userEvent.paste(text)
      await userEvent.click(panel.getByRole("button", { name: "Save changes" }))
      return { panel, description }
    }

    it("refuses a description over 5000 characters", async () => {
      const { requests } = serve([milk()])
      renderTasks()

      const { description } = await pasteDescription("d".repeat(5001))

      expect(description).toHaveAttribute("aria-invalid", "true")
      expect(description).toHaveAccessibleDescription(
        "Keep the description to 5000 characters."
      )
      expect(description).toHaveFocus()
      expect(requests.some((r) => r.method === "PATCH")).toBe(false)
    })

    it("counts an emoji as one character, as the server does", async () => {
      const { requests } = serve([milk()])
      renderTasks()

      const { panel } = await pasteDescription("😀".repeat(5000))

      await panel.findByText("Changes saved")
      expect(await lastBody(requests, "PATCH", "/api/v1/tasks/5")).toEqual({
        description: "😀".repeat(5000),
      })
    })

    it("saves a description of exactly 5000 characters", async () => {
      const { requests } = serve([milk()])
      renderTasks()

      const { panel } = await pasteDescription("d".repeat(5000))

      await panel.findByText("Changes saved")
      expect(await lastBody(requests, "PATCH", "/api/v1/tasks/5")).toEqual({
        description: "d".repeat(5000),
      })
    })

    it("shows the server's description error next to the field", async () => {
      serve([milk()], {
        patch: () =>
          json(422, {
            error: {
              code: "validation_error",
              message: "Request validation failed",
              details: [
                {
                  loc: ["body", "description"],
                  msg: "String should have at most 5000 characters",
                },
              ],
            },
          }),
      })
      renderTasks()

      const { description } = await pasteDescription("A shorter note")

      await waitFor(() =>
        expect(description).toHaveAccessibleDescription(
          "String should have at most 5000 characters"
        )
      )
      expect(description).toHaveAttribute("aria-invalid", "true")
    })
  })

  it("keeps the archived project of a task and offers no other archived one", async () => {
    const { requests } = serve([milk({ project_id: 3 })])
    renderTasks()
    const panel = within(await openFromBoard())

    const projectSelect = panel.getByLabelText("Project")
    expect(projectSelect).toHaveValue("3")
    expect(
      within(projectSelect)
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual(["No project", "Work", "Old stuff (archived)"])

    await userEvent.selectOptions(panel.getByLabelText("Priority"), "1")
    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))

    await panel.findByText("Changes saved")
    expect(await lastBody(requests, "PATCH", "/api/v1/tasks/5")).toEqual({
      priority: 1,
    })
  })

  it("still offers the task's archived project after picking another", async () => {
    serve([milk({ project_id: 3 })])
    renderTasks()
    const panel = within(await openFromBoard())
    const projectSelect = panel.getByLabelText("Project")

    await userEvent.selectOptions(projectSelect, "2")
    await userEvent.selectOptions(projectSelect, "3")

    expect(projectSelect).toHaveValue("3")
    expect(panel.getByRole("button", { name: "Save changes" })).toHaveAttribute(
      "aria-disabled",
      "true"
    )
  })

  it("shows a project archived meanwhile at the project field", async () => {
    serve([milk({ project_id: null })], {
      patch: () => apiError(409, "conflict", "Project is archived"),
    })
    renderTasks()
    const panel = within(await openFromBoard())

    await userEvent.selectOptions(panel.getByLabelText("Project"), "2")
    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))

    expect(
      await panel.findByText("This project is archived. Pick another.")
    ).toBeVisible()
  })

  it("closes with Escape back to the filtered board, focus on the card", async () => {
    serve([milk()])
    const { router } = renderTasks("?priority=2")
    await openFromBoard()

    await userEvent.keyboard("{Escape}")

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(router.state.location.pathname).toBe("/tasks")
    expect(router.state.location.search).toBe("?priority=2")
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Buy milk" })).toHaveFocus()
    )
  })

  it("puts focus on the Close button when the panel opens", async () => {
    serve([milk()])
    renderTasks()

    const panel = within(await openFromBoard())

    await waitFor(() =>
      expect(panel.getByRole("button", { name: "Close" })).toHaveFocus()
    )
  })

  it("puts focus on the page when the task's card is gone after closing", async () => {
    serve([milk()])
    renderTasks("?priority=2")
    const panel = within(await openFromBoard())

    await userEvent.selectOptions(panel.getByLabelText("Priority"), "4")
    await userEvent.click(panel.getByRole("button", { name: "Save changes" }))
    await panel.findByText("Changes saved")
    // The board's filter now hides the task's card.
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "Buy milk", hidden: true })
      ).not.toBeInTheDocument()
    )
    await userEvent.keyboard("{Escape}")

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    await waitFor(() =>
      expect(document.getElementById("main-content")).toHaveFocus()
    )
  })

  it.each(["abc", "0", "2147483648"])(
    "says a malformed task id (%s) is not found, without asking the server",
    async (id) => {
      const { requests } = stubTasks([milk()])
      renderApp(`/tasks/${id}`, { token: "t" })

      expect(
        await screen.findByRole("dialog", { name: "Task not found" })
      ).toBeInTheDocument()
      expect(
        requests.some((r) => new URL(r.url).pathname === `/api/v1/tasks/${id}`)
      ).toBe(false)
    }
  )

  it("closes a deep-linked task to the board with its view", async () => {
    serve([milk()])
    const { router } = renderApp("/tasks/5?view=list", { token: "t" })
    const panel = within(
      await screen.findByRole("dialog", { name: "Buy milk" })
    )

    await userEvent.click(panel.getByRole("button", { name: "Close" }))

    await waitFor(() => expect(router.state.location.pathname).toBe("/tasks"))
    expect(router.state.location.search).toBe("?view=list")
  })

  it("asks before dropping unsaved changes", async () => {
    serve([milk()])
    const { router } = renderTasks()
    const panel = within(await openFromBoard())
    await userEvent.type(panel.getByLabelText("Title"), " today")

    await userEvent.keyboard("{Escape}")
    const confirm = await screen.findByRole("alertdialog", {
      name: "Discard changes?",
    })
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Keep editing" })
    )

    expect(router.state.location.pathname).toBe("/tasks/5")
    expect(panel.getByLabelText("Title")).toHaveValue("Buy milk today")

    await act(() => router.navigate(-1))
    await userEvent.click(
      within(
        await screen.findByRole("alertdialog", { name: "Discard changes?" })
      ).getByRole("button", { name: "Discard" })
    )

    await waitFor(() => expect(router.state.location.pathname).toBe("/tasks"))
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
  })

  describe("deleting the task", () => {
    function requestsOf(requests: Request[], method: string, path: string) {
      return requests.filter(
        (r) => r.method === method && new URL(r.url).pathname === path
      )
    }

    async function askToDelete(panel: ReturnType<typeof within>) {
      await userEvent.click(panel.getByRole("button", { name: "Delete task" }))
      return within(
        await screen.findByRole("alertdialog", { name: "Delete “Buy milk”?" })
      )
    }

    it("deletes it after asking, closes to the board and drops its card", async () => {
      const { requests } = serve([milk(), task({ id: 6, title: "Call mum" })])
      const { router } = renderTasks("?priority=2")
      const panel = within(await openFromBoard())

      const loads = requestsOf(requests, "GET", "/api/v1/tasks/5").length
      const confirm = await askToDelete(panel)
      expect(
        confirm.getByText(/its attached files are deleted for good/)
      ).toBeInTheDocument()
      await userEvent.click(
        confirm.getByRole("button", { name: "Delete task" })
      )

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      )
      expect(router.state.location.pathname).toBe("/tasks")
      expect(router.state.location.search).toBe("?priority=2")
      expect(requestsOf(requests, "DELETE", "/api/v1/tasks/5")).toHaveLength(1)
      expect(
        screen.queryByRole("link", { name: "Buy milk" })
      ).not.toBeInTheDocument()
      expect(await screen.findByText("Deleted “Buy milk”")).toBeInTheDocument()
      await waitFor(() =>
        expect(document.getElementById("main-content")).toHaveFocus()
      )
      // The deleted task is not asked for again (it would say Task not found).
      expect(requestsOf(requests, "GET", "/api/v1/tasks/5")).toHaveLength(loads)
    })

    it("says the task is not found when it is opened again", async () => {
      serve([milk()])
      const { router } = renderTasks()
      const panel = within(await openFromBoard())

      const confirm = await askToDelete(panel)
      await userEvent.click(
        confirm.getByRole("button", { name: "Delete task" })
      )
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      )
      // Forward in the browser's history, back to the task's address.
      await act(() => router.navigate(1))

      expect(
        await screen.findByRole("dialog", { name: "Task not found" })
      ).toBeInTheDocument()
      expect(screen.queryByLabelText("Title")).not.toBeInTheDocument()
    })

    it("says it deleted the task in a region the open dialogs do not hide", async () => {
      serve([milk()])
      renderTasks()
      const panel = within(await openFromBoard())

      await askToDelete(panel)

      // The text comes while both dialogs are still open: Base UI hides
      // everything outside them from screen readers except live regions.
      const region = document.getElementById("task-details-announcement")
      expect(region).not.toBeNull()
      expect(region!.closest('[aria-hidden="true"]')).toBeNull()
    })

    it("keeps the task when the user changes their mind", async () => {
      const { requests } = serve([milk()])
      const { router } = renderTasks()
      const panel = within(await openFromBoard())

      const confirm = await askToDelete(panel)
      await userEvent.click(confirm.getByRole("button", { name: "Keep task" }))

      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
      )
      expect(router.state.location.pathname).toBe("/tasks/5")
      expect(panel.getByLabelText("Title")).toHaveValue("Buy milk")
      expect(requestsOf(requests, "DELETE", "/api/v1/tasks/5")).toHaveLength(0)
    })

    it("shows a refusal and loses nothing: the task, its card and the edits stay", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      serve([milk()], {
        delete: () => apiError(500, "internal_error", "Something went wrong"),
      })
      const { router } = renderTasks()
      const panel = within(await openFromBoard())
      await userEvent.type(panel.getByLabelText("Title"), " today")

      const confirm = await askToDelete(panel)
      await userEvent.click(
        confirm.getByRole("button", { name: "Delete task" })
      )

      expect(await confirm.findByRole("alert")).toBeInTheDocument()
      await userEvent.click(confirm.getByRole("button", { name: "Keep task" }))
      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
      )
      expect(router.state.location.pathname).toBe("/tasks/5")
      expect(panel.getByLabelText("Title")).toHaveValue("Buy milk today")
      expect(
        screen.getByRole("link", { name: "Buy milk", hidden: true })
      ).toBeInTheDocument()
    })

    it("closes as deleted when the task is already gone", async () => {
      const tasks = [milk()]
      // Deleted meanwhile, say in another tab: the list no longer has it.
      serve(tasks, {
        delete: () => {
          tasks.length = 0
          return apiError(404, "not_found", "Task not found")
        },
      })
      const { router } = renderTasks()
      const panel = within(await openFromBoard())

      const confirm = await askToDelete(panel)
      await userEvent.click(
        confirm.getByRole("button", { name: "Delete task" })
      )

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      )
      expect(router.state.location.pathname).toBe("/tasks")
      expect(
        screen.queryByRole("link", { name: "Buy milk" })
      ).not.toBeInTheDocument()
    })

    it("does not ask to discard unsaved edits of a task it deleted", async () => {
      serve([milk()])
      const { router } = renderTasks()
      const panel = within(await openFromBoard())
      await userEvent.type(panel.getByLabelText("Title"), " today")

      const confirm = await askToDelete(panel)
      await userEvent.click(
        confirm.getByRole("button", { name: "Delete task" })
      )

      await waitFor(() => expect(router.state.location.pathname).toBe("/tasks"))
      expect(
        screen.queryByRole("alertdialog", { name: "Discard changes?" })
      ).not.toBeInTheDocument()
    })

    it("waits for a save on its way before it deletes", async () => {
      let answer: (response: Response) => void = () => {}
      const tasks = [milk()]
      const { requests } = serve(tasks, {
        patch: () =>
          new Promise<Response>((resolve) => {
            answer = resolve
          }),
      })
      renderTasks()
      const panel = within(await openFromBoard())
      await userEvent.type(panel.getByLabelText("Title"), " today")
      await userEvent.click(panel.getByRole("button", { name: "Save changes" }))

      const confirm = await askToDelete(panel)
      const button = confirm.getByRole("button", { name: "Delete task" })
      expect(button).toHaveAttribute("aria-disabled", "true")
      await userEvent.click(button)
      expect(requestsOf(requests, "DELETE", "/api/v1/tasks/5")).toHaveLength(0)

      answer(json(200, { ...tasks[0], title: "Buy milk today" }))
      await waitFor(() =>
        expect(button).toHaveAttribute("aria-disabled", "false")
      )
      await userEvent.click(button)
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      )
      expect(requestsOf(requests, "DELETE", "/api/v1/tasks/5")).toHaveLength(1)
    })

    it("sends the delete once while it runs", async () => {
      let answer: (response: Response) => void = () => {}
      const { requests } = serve([milk()], {
        delete: () =>
          new Promise<Response>((resolve) => {
            answer = resolve
          }),
      })
      renderTasks()
      const panel = within(await openFromBoard())

      const confirm = await askToDelete(panel)
      const button = confirm.getByRole("button", { name: "Delete task" })
      await userEvent.click(button)
      await userEvent.click(button)

      expect(requestsOf(requests, "DELETE", "/api/v1/tasks/5")).toHaveLength(1)
      answer(new Response(null, { status: 204 }))
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      )
    })
  })
})
