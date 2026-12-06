import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { apiError } from "@/test/render-app"
import { project, renderTasks, stubTasks, task } from "@/test/tasks"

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
