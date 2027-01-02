import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest"

import { applyMove, type Move, type Task } from "@/features/tasks/board"
import { kyivSettings } from "@/test/calendar"
import { apiError, json } from "@/test/render-app"
import {
  allowSlowBoardRenders,
  project,
  renderTasks,
  stubBoardGeometry,
  stubPageScroll,
  stubTasks,
  task,
} from "@/test/tasks"

allowSlowBoardRenders()

/** The task titles in a column, top to bottom. */
function cards(column: string): string[] {
  const region = screen.getByRole("region", { name: column })
  return within(region)
    .queryAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent ?? "")
}

async function board() {
  await screen.findByRole("region", { name: "To do" })
}

const work = project({ id: 2, name: "Work" })
const home = project({ id: 3, name: "Home", status: "archived" })

describe("TasksPage board", () => {
  it("loads the board tasks in board order and shows them by column", async () => {
    const { requests } = stubTasks([
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Ship it", status: "done" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
      task({ id: 4, title: "Plan sprint", status: "todo" }),
    ])
    renderTasks()
    await board()

    expect(
      screen.getByRole("heading", { level: 1, name: "Tasks" })
    ).toBeInTheDocument()
    expect(await screen.findByText("Write spec")).toBeInTheDocument()
    expect(cards("To do")).toEqual(["Write spec", "Plan sprint"])
    expect(cards("In progress")).toEqual(["Review PR"])
    expect(cards("Done")).toEqual(["Ship it"])

    const url = new URL(requests[0].url)
    expect(url.searchParams.getAll("status")).toEqual([
      "todo",
      "in_progress",
      "done",
    ])
    expect(url.searchParams.get("sort")).toBe("position")
  })

  it("shows the priority, the project and the deadline on a card", async () => {
    // The card adds the year to a deadline that is not in the current one.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-08T10:00:00Z"),
    })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    stubTasks(
      [
        task({
          id: 1,
          title: "Write spec",
          priority: 1,
          project_id: 2,
          // 10 Dec, 01:00 in Kyiv: the user's timezone, not UTC.
          due_at: "2026-12-09T23:00:00Z",
        }),
      ],
      { projects: [work] }
    )
    renderTasks()
    await board()

    const card = (await screen.findByText("Write spec")).closest("article")!
    expect(within(card).getByText("P1")).toBeInTheDocument()
    expect(await within(card).findByText("Work")).toBeInTheDocument()
    expect(await within(card).findByText("Due 10 Dec")).toBeInTheDocument()
    expect(
      within(card).getByRole("link", { name: "Write spec" })
    ).toHaveAttribute("href", "/tasks/1")
  })

  it("shows the year of a deadline that is not in this year", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-08T10:00:00Z"),
    })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    stubTasks([
      // 1 Jan 2027, 00:30 in Kyiv: still 2026 in UTC.
      task({ id: 1, title: "Write spec", due_at: "2026-12-31T22:30:00Z" }),
    ])
    renderTasks()
    await board()

    const card = (await screen.findByText("Write spec")).closest("article")!
    expect(within(card).getByText("Due 1 Jan 2027")).toBeInTheDocument()
  })

  it("says which open tasks are past their deadline", async () => {
    stubTasks([
      task({ id: 1, title: "Late", due_at: "2020-03-01T10:00:00Z" }),
      task({ id: 2, title: "Later", due_at: "2099-03-01T10:00:00Z" }),
      task({
        id: 3,
        title: "Finished late",
        status: "done",
        due_at: "2020-03-01T10:00:00Z",
      }),
    ])
    renderTasks()
    await board()

    const card = async (title: string) =>
      (await screen.findByText(title)).closest("article")!
    expect(within(await card("Late")).getByText("Overdue,")).toBeInTheDocument()
    expect(within(await card("Later")).queryByText("Overdue,")).toBeNull()
    expect(
      within(await card("Finished late")).queryByText("Overdue,")
    ).toBeNull()
  })

  it("counts a task as overdue from the day after its deadline, as the filter does", async () => {
    // 12:00 on Tuesday 8 Dec in Kyiv, the user's timezone.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-08T10:00:00Z"),
    })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    stubTasks([
      // 09:00 today in Kyiv: past, but not overdue yet.
      task({ id: 1, title: "This morning", due_at: "2026-12-08T07:00:00Z" }),
      // 22:00 yesterday in Kyiv.
      task({ id: 2, title: "Last night", due_at: "2026-12-07T20:00:00Z" }),
    ])
    renderTasks()
    await board()

    const card = async (title: string) =>
      (await screen.findByText(title)).closest("article")!
    expect(
      within(await card("This morning")).queryByText("Overdue,")
    ).toBeNull()
    expect(
      within(await card("Last night")).getByText("Overdue,")
    ).toBeInTheDocument()
  })

  it("shows an error with a retry when the tasks do not load", async () => {
    let fail = true
    stubTasks([task({ title: "Write spec" })], {
      extra: {
        "GET /api/v1/tasks": () =>
          fail
            ? apiError(500, "internal_error", "Server error")
            : new Response(
                JSON.stringify([task({ id: 1, title: "Write spec" })]),
                { headers: { "Content-Type": "application/json" } }
              ),
      },
    })
    renderTasks()

    expect(
      await screen.findByRole("heading", { name: "Could not load tasks" })
    ).toBeInTheDocument()
    fail = false
    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Write spec")).toBeInTheDocument()
  })

  it("filters by project from the URL and the project select", async () => {
    stubTasks(
      [
        task({ id: 1, title: "Work task", project_id: 2 }),
        task({ id: 2, title: "Home task", project_id: 3 }),
        task({ id: 3, title: "Loose task", project_id: null }),
      ],
      { projects: [work, home] }
    )
    const { router } = renderTasks("?project=2")
    await board()
    await screen.findByText("Work task")
    expect(cards("To do")).toEqual(["Work task"])

    const select = screen.getByRole("combobox", { name: "Project" })
    await screen.findByRole("option", { name: "Home (archived)" })
    await userEvent.selectOptions(select, "none")
    expect(router.state.location.search).toBe("?project=none")
    expect(cards("To do")).toEqual(["Loose task"])

    await userEvent.selectOptions(select, "")
    expect(router.state.location.search).toBe("")
    expect(cards("To do")).toEqual(["Work task", "Home task", "Loose task"])
  })

  it("says when the filters hide every card, with a way to clear them", async () => {
    stubTasks([task({ id: 1, title: "Write spec", priority: 2 })])
    const { router } = renderTasks("?priority=1")
    await board()

    const title = await screen.findByRole("heading", {
      level: 2,
      name: "No tasks match the filters",
    })
    const hint = title.closest<HTMLElement>('[data-slot="empty"]')!
    await userEvent.click(
      within(hint).getByRole("button", { name: "Clear filters" })
    )

    expect(router.state.location.search).toBe("")
    expect(cards("To do")).toEqual(["Write spec"])
    expect(screen.queryByText("No tasks match the filters")).toBeNull()
  })

  it("does not blame the filters for a board with no tasks", async () => {
    stubTasks([])
    renderTasks()
    await board()

    expect(screen.queryByText("No tasks match the filters")).toBeNull()
  })

  it("shows an unknown project from the URL in the filter", async () => {
    stubTasks([task({ id: 1, title: "Work task", project_id: 2 })], {
      projects: [work],
    })
    renderTasks("?project=999")
    await board()

    const select = screen.getByRole("combobox", { name: "Project" })
    const unknown = await screen.findByRole("option", {
      name: "Unknown project",
    })
    expect(select).toHaveValue("999")
    expect((unknown as HTMLOptionElement).selected).toBe(true)
  })

  it("filters by priority and clears the filters", async () => {
    stubTasks([
      task({ id: 1, title: "Urgent", priority: 1 }),
      task({ id: 2, title: "Normal", priority: 3 }),
      task({ id: 3, title: "High", priority: 2 }),
    ])
    const { router } = renderTasks()
    await board()
    await screen.findByText("Urgent")

    await userEvent.click(screen.getByRole("button", { name: "P1" }))
    await userEvent.click(screen.getByRole("button", { name: "P2" }))
    expect(router.state.location.search).toBe("?priority=1%2C2")
    expect(cards("To do")).toEqual(["Urgent", "High"])

    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }))
    expect(router.state.location.search).toBe("")
    expect(cards("To do")).toEqual(["Urgent", "Normal", "High"])
  })
})

describe("TasksPage overdue filter", () => {
  // 00:30 on Tuesday 8 Dec in Kyiv, still Monday in UTC. Only Date is faked.
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-07T22:30:00Z"),
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const late = [
    // 23:00 on Monday in Kyiv: overdue.
    task({ id: 1, title: "Yesterday", due_at: "2026-12-07T21:00:00Z" }),
    // 00:10 today in Kyiv: not overdue, though Monday in UTC.
    task({ id: 2, title: "Today", due_at: "2026-12-07T22:10:00Z" }),
    task({ id: 3, title: "No date" }),
    task({
      id: 4,
      title: "Started",
      status: "in_progress",
      due_at: "2026-12-01T10:00:00Z",
    }),
    task({
      id: 5,
      title: "Finished",
      status: "done",
      due_at: "2026-12-01T10:00:00Z",
    }),
  ]

  it("shows open tasks due before today in the user's timezone", async () => {
    stubTasks(late)
    const { router } = renderTasks("?due=overdue")
    await board()

    expect(await screen.findByText("Yesterday")).toBeInTheDocument()
    expect(cards("To do")).toEqual(["Yesterday"])
    expect(cards("In progress")).toEqual(["Started"])
    expect(cards("Done")).toEqual([])
    expect(screen.getByRole("button", { name: "Overdue" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    // A new task has no due date, so the filter would hide it at once.
    expect(screen.queryByRole("button", { name: "Add task" })).toBeNull()
    expect(
      screen.getByText("Turn off Overdue to add tasks.")
    ).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }))
    expect(router.state.location.search).toBe("")
    expect(cards("To do")).toEqual(["Yesterday", "Today", "No date"])
  })

  it("is turned on and off with its button, keeping the other filters", async () => {
    stubTasks(late)
    const { router } = renderTasks("?priority=3")
    await board()
    await screen.findByText("No date")

    const toggle = screen.getByRole("button", { name: "Overdue" })
    await userEvent.click(toggle)
    expect(router.state.location.search).toBe("?priority=3&due=overdue")
    expect(cards("To do")).toEqual(["Yesterday"])

    await userEvent.click(toggle)
    expect(router.state.location.search).toBe("?priority=3")
    expect(cards("To do")).toEqual(["Yesterday", "Today", "No date"])
  })

  it("moves focus to the column a card went to when the filter hides it", async () => {
    stubTasks(late, {
      extra: { "PATCH /api/v1/tasks/reorder": () => new Promise(() => {}) },
    })
    renderTasks("?due=overdue")
    await board()
    await screen.findByText("Yesterday")

    screen.getByRole("button", { name: 'Actions for "Yesterday"' }).focus()
    await userEvent.keyboard("{Enter}")
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Done" })
    )

    await waitFor(() => expect(cards("To do")).toEqual([]))
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Done" })).toHaveFocus()
    )
  })

  it("brings focus back with a hidden card the server refuses to move", async () => {
    let answer: (response: Response) => void = () => {}
    stubTasks(late, {
      extra: {
        "PATCH /api/v1/tasks/reorder": () =>
          new Promise<Response>((resolve) => {
            answer = resolve
          }),
      },
    })
    renderTasks("?due=overdue")
    await board()
    await screen.findByText("Yesterday")
    const menu = () =>
      screen.getByRole("button", { name: 'Actions for "Yesterday"' })

    menu().focus()
    await userEvent.keyboard("{Enter}")
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Done" })
    )
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Done" })).toHaveFocus()
    )
    answer(apiError(409, "conflict", "The board changed"))

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Yesterday"]))
    await waitFor(() => expect(menu()).toHaveFocus())
  })

  it("moves focus there after a keyboard drag too", async () => {
    stubBoardGeometry({ cardHeights: {} })
    stubTasks(late, {
      extra: { "PATCH /api/v1/tasks/reorder": () => new Promise(() => {}) },
    })
    renderTasks("?due=overdue")
    await board()
    await screen.findByText("Yesterday")

    screen.getByRole("button", { name: 'Drag "Started"' }).focus()
    await userEvent.keyboard("[Space]")
    await userEvent.keyboard("[ArrowRight]")
    await userEvent.keyboard("[Space]")

    expect(document.querySelector('[id^="DndLiveRegion"]')).toHaveTextContent(
      'Dropped "Started" at position 1 of 1 in Done.'
    )
    await waitFor(() => expect(cards("Done")).toEqual([]))
    expect(cards("In progress")).toEqual([])
    // dnd-kit tries to give the handle focus back a frame later.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByRole("heading", { name: "Done" })).toHaveFocus()
  })

  it("waits for the user's timezone before it says what is overdue", async () => {
    let answer: (response: Response) => void = () => {}
    stubTasks(late, {
      extra: {
        "GET /api/v1/users/me/settings": () =>
          new Promise<Response>((resolve) => {
            answer = resolve
          }),
      },
    })
    renderTasks("?due=overdue")

    expect(await screen.findByText("Loading tasks")).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole("region", { name: "To do" })).toBeNull()

    answer(json(200, kyivSettings))
    expect(await screen.findByText("Yesterday")).toBeInTheDocument()
    expect(cards("To do")).toEqual(["Yesterday"])
  })
})

describe("TasksPage list", () => {
  it("lists the tasks in a table, column by column", async () => {
    stubTasks(
      [
        task({ id: 1, title: "Ship it", status: "done" }),
        task({ id: 2, title: "Write spec", status: "todo", project_id: 2 }),
      ],
      { projects: [work] }
    )
    const { router } = renderTasks("?view=list")

    const table = await screen.findByRole("table", { name: "Tasks" })
    await within(table).findByText("Work")
    const rows = within(table).getAllByRole("row").slice(1)
    expect(
      rows.map((row) => within(row).getAllByRole("cell")[0].textContent)
    ).toEqual(["Write spec", "Ship it"])
    expect(within(rows[0]).getByText("To do")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Board" }))
    await waitFor(() => expect(router.state.location.search).toBe(""))
    expect(
      await screen.findByRole("region", { name: "Done" })
    ).toBeInTheDocument()
  })
})

/** Opens a card's menu and picks an item. */
async function pick(taskTitle: string, item: string) {
  await userEvent.click(
    screen.getByRole("button", { name: `Actions for "${taskTitle}"` })
  )
  await userEvent.click(await screen.findByRole("menuitem", { name: item }))
}

/** A response the test sends when it wants to. */
function deferred() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((r) => (resolve = r))
  return { promise, resolve }
}

describe("TasksPage moves", () => {
  it("moves a card to the end of another column at once and saves it", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Review PR", status: "in_progress" }),
    ]
    const reply = deferred()
    const { requests } = stubTasks(tasks, {
      extra: { "PATCH /api/v1/tasks/reorder": () => reply.promise },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")

    // On screen before the server answers.
    expect(cards("In progress")).toEqual(["Review PR", "Write spec"])
    expect(cards("To do")).toEqual([])
    const reorder = requests.find((r) => r.method === "PATCH")!
    expect(await reorder.json()).toEqual({
      task_id: 1,
      status: "in_progress",
      after_id: 2,
    })

    // The server's board after the move; the page reloads it.
    tasks.reverse()
    tasks[1] = { ...tasks[1], status: "in_progress" }
    reply.resolve(json(200, tasks[1]))
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "GET")).toHaveLength(2)
    )
    expect(cards("In progress")).toEqual(["Review PR", "Write spec"])
  })

  it("moves a card up and down within its column", async () => {
    const tasks = [
      task({ id: 1, title: "First" }),
      task({ id: 2, title: "Second" }),
      task({ id: 3, title: "Third" }),
    ]
    const { requests } = stubTasks(tasks, {
      extra: {
        // Saves the move, like the server, so the reload keeps it.
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.json()) as Move
          tasks.splice(0, tasks.length, ...applyMove(tasks, move))
          return json(
            200,
            tasks.find((t) => t.id === move.task_id)
          )
        },
      },
    })
    renderTasks()
    await screen.findByText("Third")

    await pick("Third", "Move up")
    expect(cards("To do")).toEqual(["First", "Third", "Second"])
    await pick("First", "Move down")
    await waitFor(() =>
      expect(cards("To do")).toEqual(["Third", "First", "Second"])
    )

    const bodies = await Promise.all(
      requests.filter((r) => r.method === "PATCH").map((r) => r.json())
    )
    expect(bodies).toEqual([
      { task_id: 3, status: "todo", after_id: 1 },
      { task_id: 1, status: "todo", after_id: 3 },
    ])
  })

  it("offers no Move up on the first card", async () => {
    stubTasks([task({ id: 1, title: "Only" })])
    renderTasks()
    await screen.findByText("Only")

    await userEvent.click(
      screen.getByRole("button", { name: 'Actions for "Only"' })
    )
    await screen.findByRole("menuitem", { name: "Move to Done" })
    expect(screen.queryByRole("menuitem", { name: "Move up" })).toBeNull()
    expect(screen.queryByRole("menuitem", { name: "Move down" })).toBeNull()
  })

  it("puts the card back and says why when the server refuses the move", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Review PR", status: "in_progress" }),
    ]
    let loads = 0
    stubTasks(tasks, {
      extra: {
        // The reload after the error fails too (the server is down), so
        // only the rollback can put the card back.
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        "PATCH /api/v1/tasks/reorder": () =>
          apiError(
            409,
            "conflict",
            "after_id task is not in the target column"
          ),
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent('Could not move "Write spec"')
    expect(alert).toHaveTextContent("after_id task is not in the target column")
    expect(cards("To do")).toEqual(["Write spec"])
    expect(cards("In progress")).toEqual(["Review PR"])

    await userEvent.click(
      within(alert).getByRole("button", { name: "Dismiss" })
    )
    expect(screen.queryByRole("alert")).toBeNull()
  })
})

describe("TasksPage quick add", () => {
  /** Opens the quick add form of the To do column. */
  async function openQuickAdd() {
    const todo = await screen.findByRole("region", { name: "To do" })
    await userEvent.click(
      within(todo).getByRole("button", { name: "Add task" })
    )
    return within(todo).getByRole("textbox", { name: "Task title" })
  }

  it("creates a task at the end of To do, in the filtered project", async () => {
    const tasks = [task({ id: 1, title: "Write spec", project_id: 2 })]
    const { requests } = stubTasks(tasks, {
      projects: [work],
      extra: {
        "POST /api/v1/tasks": async (request) => {
          const body = await request.json()
          const created = task({ id: 50, ...body })
          tasks.push(created)
          return json(200, created)
        },
      },
    })
    renderTasks("?project=2")
    await screen.findByText("Write spec")

    const input = await openQuickAdd()
    expect(input).toHaveFocus()
    await userEvent.type(input, "Buy milk{Enter}")

    await waitFor(() =>
      expect(cards("To do")).toEqual(["Write spec", "Buy milk"])
    )
    const post = requests.find((r) => r.method === "POST")!
    expect(await post.json()).toEqual({
      title: "Buy milk",
      project_id: 2,
      priority: 3,
    })
    // Ready for the next one.
    expect(input).toHaveValue("")
    expect(input).toHaveFocus()
  })

  it("keeps the title and says why when the server refuses it", async () => {
    stubTasks([], {
      extra: {
        "POST /api/v1/tasks": () =>
          apiError(422, "validation_error", "Title is too long"),
      },
    })
    renderTasks()

    const input = await openQuickAdd()
    await userEvent.type(input, "Buy milk{Enter}")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Title is too long"
    )
    expect(input).toHaveValue("Buy milk")
    expect(input).toHaveAttribute("aria-invalid", "true")
  })

  it("opens Add task without an error left from a form the filter closed", async () => {
    stubTasks([task({ id: 1, title: "Write spec", project_id: 2 })], {
      projects: [work, home],
      extra: {
        "POST /api/v1/tasks": () =>
          apiError(422, "validation_error", "Title is too long"),
      },
    })
    renderTasks()
    const input = await openQuickAdd()
    await userEvent.type(input, "Buy milk{Enter}")
    await screen.findByRole("alert")
    const select = screen.getByRole("combobox", { name: "Project" })
    await screen.findByRole("option", { name: "Home (archived)" })

    await userEvent.selectOptions(select, "3")
    await userEvent.selectOptions(select, "")
    await openQuickAdd()

    expect(screen.queryByText("Title is too long")).toBeNull()
  })

  it("does not send a blank title", async () => {
    const { requests } = stubTasks([])
    renderTasks()

    const input = await openQuickAdd()
    await userEvent.type(input, "   {Enter}")

    expect(requests.some((r) => r.method === "POST")).toBe(false)
    expect(input).toHaveFocus()
  })

  it("announces the task it added", async () => {
    const tasks = [task({ id: 1, title: "Write spec" })]
    stubTasks(tasks, {
      extra: {
        "POST /api/v1/tasks": async (request) => {
          const created = task({ id: 50, ...(await request.json()) })
          tasks.push(created)
          return json(200, created)
        },
      },
    })
    renderTasks()
    const title = await openQuickAdd()

    await userEvent.type(title, "Buy milk{Enter}")

    const todo = screen.getByRole("region", { name: "To do" })
    await waitFor(() =>
      expect(within(todo).getByRole("status")).toHaveTextContent(
        'Added "Buy milk" to To do'
      )
    )
    expect(title).toHaveValue("")
  })

  it.each([
    ["3", '"Home" is archived: tasks cannot be added to it.'],
    ["999", "This project does not exist: tasks cannot be added to it."],
  ])(
    "says why tasks cannot be added on project %s",
    async (project, reason) => {
      stubTasks([task({ id: 1, title: "Write spec", project_id: 2 })], {
        projects: [work, home],
      })
      renderTasks(`?project=${project}`)
      const todo = await screen.findByRole("region", { name: "To do" })

      expect(await within(todo).findByText(reason)).toBeInTheDocument()
      expect(
        within(todo).queryByRole("button", { name: "Add task" })
      ).toBeNull()
    }
  )

  it("closes with Escape and gives focus back to the button", async () => {
    stubTasks([])
    renderTasks()

    const input = await openQuickAdd()
    await userEvent.type(input, "{Escape}")

    expect(input).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Add task" })).toHaveFocus()
  })

  // Arrow keys on a closed select change it at every step: passing an
  // archived project must not throw the user out of the select.
  it.each([
    ["closed", (input: HTMLElement) => userEvent.type(input, "{Escape}")],
    ["open", (input: HTMLElement) => userEvent.type(input, "half typed")],
  ])(
    "leaves focus on the project filter when Add task (%s) comes back",
    async (_, leave) => {
      stubTasks([task({ id: 1, title: "Write spec", project_id: 2 })], {
        projects: [work, home],
      })
      renderTasks()
      await leave(await openQuickAdd())
      const select = screen.getByRole("combobox", { name: "Project" })
      await screen.findByRole("option", { name: "Home (archived)" })

      await userEvent.selectOptions(select, "3")
      await userEvent.selectOptions(select, "2")

      const todo = screen.getByRole("region", { name: "To do" })
      await within(todo).findByRole("button", { name: "Add task" })
      expect(select).toHaveFocus()
    }
  )
})

describe("TasksPage keyboard drag", () => {
  afterEach(() => {
    // A test that fails mid-drag leaves the drag on: dnd-kit then takes the
    // next test's Space as a drop, and "Buy milk" was typed as "Buymilk".
    // Escape cancels the drag, as in the mouse drag tests below.
    fireEvent.keyDown(document, { code: "Escape" })
    vi.restoreAllMocks()
  })

  /** Picks a card up by its handle with the keyboard. */
  async function pickUp(title: string) {
    screen.getByRole("button", { name: `Drag "${title}"` }).focus()
    await userEvent.keyboard("[Space]")
  }

  it("drags a card into another column with the arrow keys", async () => {
    stubBoardGeometry()
    const { requests } = stubTasks(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 2, title: "Review PR", status: "in_progress" }),
      ],
      {
        extra: {
          "PATCH /api/v1/tasks/reorder": () => json(200, task({ id: 1 })),
        },
      }
    )
    renderTasks()
    await screen.findByText("Write spec")

    await pickUp("Write spec")
    await userEvent.keyboard("[ArrowRight]")
    await userEvent.keyboard("[Space]")

    const reorder = await waitFor(() => {
      const found = requests.find((r) => r.method === "PATCH")
      expect(found).toBeDefined()
      return found!
    })
    expect(await reorder.json()).toEqual({
      task_id: 1,
      status: "in_progress",
      after_id: null,
    })
  })

  it("gives focus back to the handle when the server refuses the drop", async () => {
    stubBoardGeometry()
    const reply = deferred()
    let loads = 0
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Review PR", status: "in_progress" }),
    ]
    stubTasks(tasks, {
      extra: {
        // The reload after the move fails, so only the board itself can put
        // the card back.
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        "PATCH /api/v1/tasks/reorder": () => reply.promise,
      },
    })
    renderTasks()
    await screen.findByText("Write spec")
    const handle = () =>
      screen.getByRole("button", { name: 'Drag "Write spec"' })

    await pickUp("Write spec")
    await userEvent.keyboard("[ArrowRight]")
    await userEvent.keyboard("[Space]")
    await waitFor(() => expect(cards("In progress")).toContain("Write spec"))
    await waitFor(() => expect(handle()).toHaveFocus())
    reply.resolve(
      apiError(409, "conflict", "after_id task is not in the target column")
    )

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    await waitFor(() => expect(handle()).toHaveFocus())
  })

  it("gives focus back to the handle when the drop is refused at once", async () => {
    stubBoardGeometry()
    let loads = 0
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Review PR", status: "in_progress" }),
    ]
    stubTasks(tasks, {
      extra: {
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        // Before dnd-kit gives focus back to the handle after the drop.
        "PATCH /api/v1/tasks/reorder": () =>
          apiError(
            409,
            "conflict",
            "after_id task is not in the target column"
          ),
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pickUp("Write spec")
    await userEvent.keyboard("[ArrowRight]")
    await userEvent.keyboard("[Space]")

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: 'Drag "Write spec"' })
      ).toHaveFocus()
    )
  })

  it("gives focus back to the handle after a drop when the card was refused in the air", async () => {
    stubBoardGeometry()
    const replies = [deferred(), deferred()]
    let patches = 0
    let loads = 0
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Review PR", status: "in_progress" }),
    ]
    stubTasks(tasks, {
      extra: {
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        "PATCH /api/v1/tasks/reorder": () => replies[patches++].promise,
      },
    })
    const refused = () =>
      apiError(409, "conflict", "after_id task is not in the target column")
    renderTasks()
    await screen.findByText("Write spec")
    const handle = () =>
      screen.getByRole("button", { name: 'Drag "Write spec"' })

    // Moved to In progress from the menu; picked up again before the answer.
    await pick("Write spec", "Move to In progress")
    await waitFor(() => expect(cards("In progress")).toContain("Write spec"))
    await pickUp("Write spec")
    // Refused while the card is in the air (back to To do on the board);
    // the user drops it at the top of In progress instead.
    replies[0].resolve(refused())
    await screen.findByRole("alert")
    await userEvent.keyboard("[ArrowUp]")
    await userEvent.keyboard("[Space]")
    await waitFor(() =>
      expect(cards("In progress")).toEqual(["Write spec", "Review PR"])
    )
    await waitFor(() => expect(handle()).toHaveFocus())
  })

  it("keeps a drag going when an earlier drop finishes saving", async () => {
    stubBoardGeometry()
    const tasks = [
      task({ id: 1, title: "First", status: "todo" }),
      task({ id: 2, title: "Second", status: "todo" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
    ]
    const first = deferred()
    const { requests } = stubTasks(tasks, {
      extra: {
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.clone().json()) as Move
          const reply = move.task_id === 1 ? await first.promise : json(200, {})
          tasks.splice(0, tasks.length, ...applyMove(tasks, move))
          return reply
        },
      },
    })
    renderTasks()
    await screen.findByText("First")

    // Drop "First" into In progress; the server is slow to answer.
    await pickUp("First")
    await userEvent.keyboard("[ArrowRight]")
    await userEvent.keyboard("[Space]")
    await waitFor(() => expect(cards("In progress")).toContain("First"))
    // dnd-kit gives the dropped card's handle focus back a frame later. On a
    // busy runner that frame came after "Second" was focused, so Space picked
    // "First" up again and "Second" never moved.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: 'Drag "First"' })).toHaveFocus()
    )

    // While it saves, pick "Second" up and take it to In progress too.
    await pickUp("Second")
    await userEvent.keyboard("[ArrowRight]")
    await waitFor(() => expect(cards("In progress")).toContain("Second"))

    // The first drop finishes saving (and the board reloads).
    first.resolve(json(200, {}))
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "GET")).toHaveLength(2)
    )
    await new Promise((resolve) => setTimeout(resolve, 50))

    // The drag of "Second" is still on, and dropping it saves it.
    expect(cards("In progress")).toContain("Second")
    await userEvent.keyboard("[Space]")
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(2)
    )
  })
})

describe("TasksPage mouse drag", () => {
  afterEach(() => {
    // dnd-kit takes its listeners off the document only when a drag ends,
    // not when the board unmounts: a card still held here was dropped by
    // the next test's mouse up, and that drop's PATCH went to the next
    // test's server. Escape cancels the drag (this runs before cleanup).
    fireEvent.keyDown(document, { code: "Escape" })
    vi.restoreAllMocks()
  })

  // Halfway between two columns a dragged card can be as near to a card in
  // one column as to a card in the other, and which one is nearer depends on
  // the columns' size. A card moved to the other column changes it, so the
  // card went back, and on without end, until React gave up on the updates
  // and the page broke (#143).
  /**
   * Picks "Fix login" up in In progress (pressed at 300, 200) and takes it
   * halfway to To do and a little up: as near to "Plan sprint" there as to
   * "Deploy" in In progress, with the card in either column.
   */
  async function dragBetweenColumns() {
    stubBoardGeometry({ cardHeights: { "Fix login": 140 } })
    const { requests } = stubTasks(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 2, title: "Plan sprint", status: "todo" }),
        task({ id: 3, title: "Review PR", status: "in_progress" }),
        task({ id: 4, title: "Fix login", status: "in_progress" }),
        task({ id: 5, title: "Deploy", status: "in_progress" }),
      ],
      {
        extra: {
          "PATCH /api/v1/tasks/reorder": () => json(200, task({ id: 4 })),
        },
      }
    )
    renderTasks()
    const card = await screen.findByRole("article", { name: "Fix login" })

    fireEvent.mouseDown(card, { button: 0, clientX: 300, clientY: 200 })
    // 10 px picks it up.
    fireEvent.mouseMove(document, { clientX: 290, clientY: 200 })
    fireEvent.mouseMove(document, { clientX: 100, clientY: 150 })
    return { requests }
  }

  it("keeps a card still between two columns while the pointer stays", async () => {
    const { requests } = await dragBetweenColumns()

    expect(screen.queryByText(/something went wrong/i)).toBeNull()
    // It stays where it went first, and the drop saves it there.
    expect(cards("To do")).toEqual(["Write spec", "Fix login", "Plan sprint"])
    fireEvent.mouseUp(document, { clientX: 100, clientY: 150 })
    const reorder = await waitFor(() => {
      const found = requests.find((r) => r.method === "PATCH")
      expect(found).toBeDefined()
      return found!
    })
    expect(await reorder.json()).toEqual({
      task_id: 4,
      status: "todo",
      after_id: 1,
    })
  })

  // Each move of the pointer let the card go back across, so a slow drag
  // through the band between the columns shook it from one to the other
  // (#162).
  it("keeps a card in its new column while the pointer moves slowly between two columns", async () => {
    await dragBetweenColumns()
    expect(cards("To do")).toEqual(["Write spec", "Fix login", "Plan sprint"])

    for (const x of [101, 102, 103]) {
      fireEvent.mouseMove(document, { clientX: x, clientY: 150 })
      expect(cards("To do")).toEqual(["Write spec", "Fix login", "Plan sprint"])
    }
  })

  // The band runs up and down between the columns: a card held only for
  // a few px still went back across every 16 px along it.
  it("keeps a card in its new column while the pointer moves slowly along the band between two columns", async () => {
    await dragBetweenColumns()
    expect(cards("To do")).toEqual(["Write spec", "Fix login", "Plan sprint"])

    for (let y = 149; y >= 118; y--) {
      fireEvent.mouseMove(document, { clientX: 100, clientY: y })
      expect(cards("To do")).toEqual(["Write spec", "Fix login", "Plan sprint"])
    }
  })

  it("moves the card on once the pointer moves again", async () => {
    await dragBetweenColumns()
    expect(cards("To do")).toEqual(["Write spec", "Fix login", "Plan sprint"])

    // Back over its own spot in In progress.
    fireEvent.mouseMove(document, { clientX: 300, clientY: 200 })

    expect(cards("In progress")).toEqual(["Review PR", "Fix login", "Deploy"])
  })

  it("drops the card where the pointer is after the page scrolls under it", async () => {
    const scrollTo = stubPageScroll()
    const { requests } = await dragBetweenColumns()
    expect(cards("To do")).toEqual(["Write spec", "Fix login", "Plan sprint"])

    // The page scrolls (as it does by itself near the edge of the window),
    // the pointer stays: it is over "Plan sprint" now.
    scrollTo(150)
    fireEvent.mouseUp(document, { clientX: 100, clientY: 150 })

    const reorder = await waitFor(() => {
      const found = requests.find((r) => r.method === "PATCH")
      expect(found).toBeDefined()
      return found!
    })
    expect(await reorder.json()).toEqual({
      task_id: 4,
      status: "todo",
      after_id: 2,
    })
  })
})

describe("TasksPage menu press", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // The menu opens in a portal (the popup, and a backdrop over the page that
  // takes a press outside it), but React events still bubble through it to
  // the card's drag listeners.
  const presses = [
    [
      "a mouse",
      async (target: Element) => {
        fireEvent.mouseDown(target, { button: 0, clientX: 10, clientY: 10 })
        fireEvent.mouseMove(document, { clientX: 40, clientY: 40 })
        fireEvent.mouseUp(document, { clientX: 40, clientY: 40 })
      },
    ],
    [
      "a finger held down",
      async (target: Element) => {
        fireEvent.touchStart(target, {
          touches: [{ clientX: 10, clientY: 10 }],
        })
        // The touch sensor picks a card up after 200 ms.
        await new Promise((resolve) => setTimeout(resolve, 300))
        fireEvent.touchEnd(target)
      },
    ],
  ] as const

  /** Opens the first card's menu. */
  async function openMenu() {
    stubBoardGeometry()
    stubTasks([
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Review PR", status: "in_progress" }),
    ])
    renderTasks()
    await screen.findByText("Write spec")
    await userEvent.click(
      screen.getByRole("button", { name: 'Actions for "Write spec"' })
    )
    return screen.findByRole("menuitem", { name: "Move to Done" })
  }

  /** dnd-kit announces every drag (picked up, dropped) in its live region. */
  function expectNoDrag() {
    const announced = document.querySelector('[id^="DndLiveRegion"]')
    expect(announced).not.toBeNull()
    expect(announced!.textContent).toBe("")
  }

  it.each(presses)(
    "does not drag a card from its menu with %s",
    async (_, press) => {
      const item = await openMenu()

      await press(item)

      expectNoDrag()
    }
  )

  it.each(presses)(
    "does not drag a card from around its open menu with %s",
    async (_, press) => {
      await openMenu()
      const backdrop = document.querySelector(
        '[role="presentation"][data-base-ui-inert]'
      )
      expect(backdrop).not.toBeNull()

      await press(backdrop!)

      expectNoDrag()
    }
  )
})

describe("TasksPage menu focus", () => {
  it.each([
    ["Move to In progress", "In progress"],
    ["Move down", "To do"],
  ])("keeps focus on the card's menu after %s", async (item, column) => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Plan sprint", status: "todo" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
    ]
    stubTasks(tasks, {
      extra: {
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.clone().json()) as Move
          tasks.splice(0, tasks.length, ...applyMove(tasks, move))
          return json(200, {})
        },
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", item)

    await waitFor(() => expect(cards(column)).toContain("Write spec"))
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: 'Actions for "Write spec"' })
      ).toHaveFocus()
    )
  })

  const refused = () =>
    apiError(409, "conflict", "after_id task is not in the target column")

  /** The board, with moves answered by replies[0], replies[1], ... */
  function stubRefusals(
    tasks: Task[],
    replies: { promise: Promise<Response> }[]
  ) {
    let patches = 0
    let loads = 0
    stubTasks(tasks, {
      extra: {
        // The reload after the moves fails, so only the board itself can
        // put the cards back.
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        "PATCH /api/v1/tasks/reorder": () => replies[patches++].promise,
      },
    })
  }

  const menuOf = (title: string) =>
    screen.getByRole("button", { name: `Actions for "${title}"` })

  it("gives focus back to the card's menu when its move is refused", async () => {
    const reply = deferred()
    stubRefusals(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 3, title: "Review PR", status: "in_progress" }),
      ],
      [reply]
    )
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
    reply.resolve(refused())

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
  })

  it("gives focus back to the card's title when its move is refused", async () => {
    const reply = deferred()
    stubRefusals(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 3, title: "Review PR", status: "in_progress" }),
      ],
      [reply]
    )
    renderTasks()
    await screen.findByText("Write spec")
    const link = () => screen.getByRole("link", { name: "Write spec" })

    await pick("Write spec", "Move to In progress")
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
    link().focus()
    reply.resolve(refused())

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    await waitFor(() => expect(link()).toHaveFocus())
  })

  it("gives focus to the card's menu button when its open menu goes with a refusal", async () => {
    const reply = deferred()
    stubRefusals(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 3, title: "Review PR", status: "in_progress" }),
      ],
      [reply]
    )
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
    // The menu again, open while the move waits for its answer.
    await userEvent.keyboard("{Enter}")
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute("role", "menuitem")
    )
    reply.resolve(refused())

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    expect(screen.queryByRole("menu")).toBeNull()
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
  })

  it("gives focus back to the card's menu when its queued move is refused", async () => {
    const replies = [deferred(), deferred()]
    stubRefusals(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 2, title: "Plan sprint", status: "todo" }),
        task({ id: 3, title: "Review PR", status: "in_progress" }),
      ],
      replies
    )
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Plan sprint", "Move to Done")
    await waitFor(() => expect(menuOf("Plan sprint")).toHaveFocus())
    // Plan sprint's move waits for Write spec's, then is refused.
    replies[0].resolve(json(200, {}))
    replies[1].resolve(refused())

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Plan sprint"]))
    await waitFor(() => expect(menuOf("Plan sprint")).toHaveFocus())
  })

  it("gives focus back to the card's menu when a filter hides the card above it", async () => {
    const reply = deferred()
    stubRefusals(
      [
        task({ id: 1, title: "Urgent", status: "todo", priority: 1 }),
        task({ id: 2, title: "Write spec", status: "todo", priority: 3 }),
        task({ id: 3, title: "Review PR", status: "in_progress", priority: 3 }),
      ],
      [reply]
    )
    renderTasks("?priority=3")
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
    reply.resolve(refused())

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
  })

  it("leaves focus on another card's menu when a move is refused", async () => {
    const replies = [deferred(), deferred()]
    stubRefusals(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 2, title: "Plan sprint", status: "todo" }),
        task({ id: 3, title: "Review PR", status: "in_progress" }),
      ],
      replies
    )
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Plan sprint", "Move to Done")
    await waitFor(() => expect(menuOf("Plan sprint")).toHaveFocus())
    replies[0].resolve(refused())

    await screen.findByRole("alert")
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    // Let the effects run before looking.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(menuOf("Plan sprint")).toHaveFocus()
  })

  it("leaves focus on the card's menu when a later move of it keeps it in place", async () => {
    const replies = [deferred(), deferred()]
    stubRefusals(
      [
        task({ id: 1, title: "Write spec", status: "todo" }),
        task({ id: 3, title: "Review PR", status: "in_progress" }),
      ],
      replies
    )
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Write spec", "Move to Done")
    await waitFor(() => expect(menuOf("Write spec")).toHaveFocus())
    // The first move is refused; the second, still on its way, keeps the
    // card in Done.
    replies[0].resolve(refused())

    await screen.findByRole("alert")
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(cards("Done")).toEqual(["Write spec"])
    expect(menuOf("Write spec")).toHaveFocus()
  })
})

describe("TasksPage move order", () => {
  it("sends a move only after the server has answered the one before", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Plan sprint", status: "todo" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
    ]
    const first = deferred()
    const { requests } = stubTasks(tasks, {
      extra: {
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.clone().json()) as Move
          const reply = move.task_id === 1 ? await first.promise : json(200, {})
          tasks.splice(0, tasks.length, ...applyMove(tasks, move))
          return reply
        },
      },
    })
    const patches = () => requests.filter((r) => r.method === "PATCH")
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Plan sprint", "Move to Done")

    // Both on screen at once; the second waits for the first's answer.
    expect(cards("Done")).toEqual(["Plan sprint"])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(patches()).toHaveLength(1)

    first.resolve(json(200, {}))
    await waitFor(() => expect(patches()).toHaveLength(2))
    expect(await patches()[1].json()).toEqual({
      task_id: 2,
      status: "done",
      after_id: null,
    })
  })
  it("says why the first of two moves failed while the second waits", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Plan sprint", status: "todo" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
    ]
    const first = deferred()
    stubTasks(tasks, {
      extra: {
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.clone().json()) as Move
          if (move.task_id === 1) return first.promise
          tasks.splice(0, tasks.length, ...applyMove(tasks, move))
          return json(200, {})
        },
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Plan sprint", "Move to Done")
    first.resolve(
      apiError(409, "conflict", "after_id task is not in the target column")
    )

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent('Could not move "Write spec"')
    expect(alert).toHaveTextContent("after_id task is not in the target column")
  })

  it("puts a refused card back at once and keeps a later move on screen", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Plan sprint", status: "todo" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
    ]
    const first = deferred()
    const second = deferred()
    const { requests } = stubTasks(tasks, {
      extra: {
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.clone().json()) as Move
          if (move.task_id === 1) return first.promise
          const reply = await second.promise
          tasks.splice(0, tasks.length, ...applyMove(tasks, move))
          return reply
        },
      },
    })
    const loads = () => requests.filter((r) => r.method === "GET")
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Plan sprint", "Move to Done")
    first.resolve(
      apiError(409, "conflict", "after_id task is not in the target column")
    )
    await screen.findByRole("alert")

    // The second move is still on its way: the refused card is back already
    // without a reload, and the other one stays where it went.
    expect(loads()).toHaveLength(1)
    expect(cards("To do")).toEqual(["Write spec"])
    expect(cards("In progress")).toEqual(["Review PR"])
    expect(cards("Done")).toEqual(["Plan sprint"])

    // Once it is saved the board reloads, and the server agrees.
    second.resolve(json(200, {}))
    await waitFor(() => expect(loads()).toHaveLength(2))
    expect(cards("To do")).toEqual(["Write spec"])
    expect(cards("Done")).toEqual(["Plan sprint"])
  })

  it("puts back and names both cards when two queued moves are refused", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Plan sprint", status: "todo" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
    ]
    const first = deferred()
    const second = deferred()
    let loads = 0
    stubTasks(tasks, {
      extra: {
        // The reload after the moves fails (the server is down), so only
        // the board itself can put the cards back.
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.clone().json()) as Move
          return move.task_id === 1 ? first.promise : second.promise
        },
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Plan sprint", "Move to Done")
    first.resolve(
      apiError(409, "conflict", "after_id task is not in the target column")
    )
    await screen.findByRole("alert")
    expect(cards("To do")).toEqual(["Write spec"])

    second.resolve(apiError(404, "not_found", "Task not found"))
    await waitFor(() =>
      expect(cards("To do")).toEqual(["Write spec", "Plan sprint"])
    )
    expect(cards("Done")).toEqual([])
    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent(
      'Could not move "Write spec" and "Plan sprint"'
    )
    expect(alert).toHaveTextContent("after_id task is not in the target column")
    expect(alert).toHaveTextContent("Task not found")

    // One Dismiss closes the alert with both.
    await userEvent.click(
      within(alert).getByRole("button", { name: "Dismiss" })
    )
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("keeps a card at the spot of its own later move when an earlier one fails", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 3, title: "Review PR", status: "in_progress" }),
    ]
    const first = deferred()
    const second = deferred()
    let patches = 0
    let loads = 0
    stubTasks(tasks, {
      extra: {
        // The reload after the moves fails, so only the board itself can
        // put the card back.
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        "PATCH /api/v1/tasks/reorder": () =>
          patches++ === 0 ? first.promise : second.promise,
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await pick("Write spec", "Move to Done")
    first.resolve(
      apiError(409, "conflict", "after_id task is not in the target column")
    )
    await screen.findByRole("alert")

    // The card's later move is still on its way: it stays where that put it.
    expect(cards("Done")).toEqual(["Write spec"])
    expect(cards("To do")).toEqual([])

    // Refused too: the card goes back to To do, where the server has it,
    // not to In progress, where the first move had put it on screen.
    second.resolve(apiError(404, "not_found", "Task not found"))
    await waitFor(() => expect(cards("To do")).toEqual(["Write spec"]))
    expect(cards("In progress")).toEqual(["Review PR"])
    expect(cards("Done")).toEqual([])
  })

  it("keeps a card where its own later move put it when a move after that fails", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Plan sprint", status: "todo" }),
      task({ id: 3, title: "Fix login bug", status: "todo" }),
    ]
    const replies = [deferred(), deferred(), deferred()]
    let patches = 0
    let loads = 0
    stubTasks(tasks, {
      extra: {
        // The reload after the moves fails, so only the board itself can
        // put the cards where the server has them.
        "GET /api/v1/tasks": () =>
          loads++ === 0
            ? json(200, tasks)
            : apiError(503, "unavailable", "Server is down"),
        "PATCH /api/v1/tasks/reorder": () => replies[patches++].promise,
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to Done")
    await pick("Write spec", "Move to To do")
    await pick("Plan sprint", "Move to In progress")
    expect(cards("To do")).toEqual(["Fix login bug", "Write spec"])

    // Refused; then the card's own later move (to the end of To do) is
    // saved; then the third move is refused.
    replies[0].resolve(
      apiError(409, "conflict", "after_id task is not in the target column")
    )
    await screen.findByRole("alert")
    replies[1].resolve(json(200, {}))
    await waitFor(() => expect(patches).toBe(3))
    replies[2].resolve(apiError(404, "not_found", "Task not found"))

    // The server has To do as Plan sprint, Fix login bug, Write spec.
    await waitFor(() =>
      expect(cards("To do")).toEqual([
        "Plan sprint",
        "Fix login bug",
        "Write spec",
      ])
    )
  })

  it("keeps a task created while the board reloads after a move", async () => {
    const tasks = [
      task({ id: 1, title: "Write spec", status: "todo" }),
      task({ id: 2, title: "Review PR", status: "in_progress" }),
    ]
    // The reload after the move is slow: it answers with the board as it
    // was when it was asked, before the new task.
    const slow = deferred()
    let gets = 0
    const { requests } = stubTasks(tasks, {
      extra: {
        "GET /api/v1/tasks": () => {
          gets += 1
          if (gets !== 2) return json(200, tasks)
          const before = [...tasks]
          return slow.promise.then(() => json(200, before))
        },
        "PATCH /api/v1/tasks/reorder": async (request) => {
          const move = (await request.clone().json()) as Move
          tasks.splice(0, tasks.length, ...applyMove(tasks, move))
          return json(200, {})
        },
        "POST /api/v1/tasks": async (request) => {
          const created = task({ id: 50, ...(await request.json()) })
          tasks.push(created)
          return json(200, created)
        },
      },
    })
    renderTasks()
    await screen.findByText("Write spec")

    await pick("Write spec", "Move to In progress")
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "GET")).toHaveLength(2)
    )
    const todo = screen.getByRole("region", { name: "To do" })
    await userEvent.click(
      within(todo).getByRole("button", { name: "Add task" })
    )
    await userEvent.type(
      within(todo).getByRole("textbox", { name: "Task title" }),
      "Buy milk{Enter}"
    )
    await waitFor(() => expect(cards("To do")).toEqual(["Buy milk"]))

    slow.resolve(json(200, []))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(cards("To do")).toEqual(["Buy milk"])
    expect(cards("In progress")).toEqual(["Review PR", "Write spec"])
  })
})

describe("TasksPage archive", () => {
  it("lists the archived tasks, the latest first, and opens one", async () => {
    const { requests } = stubTasks(
      [
        task({
          id: 7,
          title: "Old report",
          status: "archived",
          completed_at: "2026-12-10T09:00:00Z",
          project_id: 2,
        }),
        task({
          id: 8,
          title: "Missed call",
          status: "archived",
          due_at: "2026-12-09T09:00:00Z",
        }),
      ],
      { projects: [work] }
    )
    const { router } = renderTasks("?view=archive")

    const table = await screen.findByRole("table", { name: "Archived tasks" })
    await within(table).findByText("Work")
    const rows = within(table).getAllByRole("row").slice(1)
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole("cell")
          .slice(0, 2)
          .map((cell) => cell.textContent)
      )
    ).toEqual([
      ["Old report", "Done"],
      ["Missed call", "Not done"],
    ])
    const archive = requests.find((request) =>
      new URL(request.url).searchParams.has("status", "archived")
    )
    expect(new URL(archive!.url).searchParams.get("sort")).toBe("-updated_at")

    await userEvent.click(
      within(table).getByRole("link", { name: "Old report" })
    )
    await waitFor(() => expect(router.state.location.pathname).toBe("/tasks/7"))
    expect(router.state.location.search).toBe("?view=archive")
  })

  it("says why the archive is empty", async () => {
    stubTasks([])
    renderTasks("?view=archive")

    expect(
      await screen.findByRole("heading", { name: "No archived tasks" })
    ).toBeInTheDocument()
    expect(screen.getByText(/archived at midnight/)).toBeInTheDocument()
  })

  it("switches to the archive and back to the board", async () => {
    stubTasks([task({ id: 1, title: "Write spec" })])
    const { router } = renderTasks()
    await board()

    await userEvent.click(screen.getByRole("button", { name: "Archive" }))
    await waitFor(() =>
      expect(router.state.location.search).toBe("?view=archive")
    )
    await screen.findByRole("heading", { name: "No archived tasks" })

    await userEvent.click(screen.getByRole("button", { name: "Board" }))
    await waitFor(() => expect(router.state.location.search).toBe(""))
    await board()
  })
})
