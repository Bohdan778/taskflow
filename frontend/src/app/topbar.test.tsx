import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { json, renderApp } from "@/test/render-app"
import { allowSlowBoardRenders, stubTasks, task } from "@/test/tasks"

function renderAt(path: string) {
  return renderApp(path, { token: "tok" })
}

async function topbar() {
  return screen.findByRole("banner")
}

describe("topbar", () => {
  beforeAll(allowSlowBoardRenders)
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("has the search and New task on every page", async () => {
    stubTasks([])
    renderAt("/settings")
    const bar = await topbar()

    expect(
      within(bar).getByRole("button", { name: /search/i })
    ).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K")
    expect(
      within(bar).getByRole("button", { name: "New task" })
    ).toBeInTheDocument()
  })

  describe("search", () => {
    it("opens with Ctrl+K and finds tasks by any part of the title", async () => {
      stubTasks([
        task({ id: 1, title: "Write the spec" }),
        task({ id: 2, title: "Buy milk" }),
        task({ id: 3, title: "Спланувати SPECіальний тиждень" }),
      ])
      const { router } = renderAt("/settings")
      await topbar()

      await userEvent.keyboard("{Control>}k{/Control}")
      const dialog = await screen.findByRole("dialog", { name: "Search" })
      const input = within(dialog).getByRole("combobox", { name: "Search" })
      // The dialog moves focus once it has opened, a frame later.
      await waitFor(() => expect(input).toHaveFocus())

      await userEvent.type(input, "spec")
      const options = await within(dialog).findAllByRole("option")
      expect(options.map((option) => option.textContent)).toEqual([
        "Write the spec",
        "Спланувати SPECіальний тиждень",
      ])

      await userEvent.keyboard("{ArrowDown}{Enter}")
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/tasks/3")
      )
      expect(screen.queryByRole("dialog", { name: "Search" })).toBeNull()
    })

    it("opens from the button and goes to a page by its name", async () => {
      stubTasks([])
      const { router } = renderAt("/settings")
      const bar = await topbar()

      await userEvent.click(
        within(bar).getByRole("button", { name: /search/i })
      )
      const dialog = await screen.findByRole("dialog", { name: "Search" })
      await userEvent.type(within(dialog).getByRole("combobox"), "calen")
      await userEvent.click(
        await within(dialog).findByRole("option", { name: "Calendar" })
      )

      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/calendar")
      )
    })

    it("tells finished and started tasks from open ones", async () => {
      stubTasks([
        task({ id: 1, title: "Plan the week", status: "todo" }),
        task({ id: 2, title: "Plan the trip", status: "in_progress" }),
        task({ id: 3, title: "Plan the move", status: "done" }),
      ])
      renderAt("/settings")
      await topbar()

      await userEvent.keyboard("{Control>}k{/Control}")
      const dialog = await screen.findByRole("dialog", { name: "Search" })
      await userEvent.type(within(dialog).getByRole("combobox"), "plan")

      const option = (name: string) =>
        within(dialog).findByRole("option", { name })
      expect(await option("Plan the week")).not.toHaveAccessibleDescription()
      expect(await option("Plan the trip")).toHaveAccessibleDescription(
        "In progress"
      )
      expect(await option("Plan the move")).toHaveAccessibleDescription("Done")
    })

    it("says so when nothing matches", async () => {
      stubTasks([task({ id: 1, title: "Buy milk" })])
      renderAt("/settings")
      await topbar()

      await userEvent.keyboard("{Meta>}k{/Meta}")
      const dialog = await screen.findByRole("dialog", { name: "Search" })
      await userEvent.type(within(dialog).getByRole("combobox"), "zzz")

      expect(await within(dialog).findByText("Nothing found")).toBeVisible()
      expect(within(dialog).queryAllByRole("option")).toEqual([])
    })
  })

  describe("New task", () => {
    it("creates the task and opens its details", async () => {
      const tasks = [task({ id: 1, title: "Buy milk" })]
      const { requests } = stubTasks(tasks, {
        extra: {
          "POST /api/v1/tasks": async (request) => {
            const body = await request.json()
            const created = task({ id: 77, ...body })
            tasks.push(created)
            return json(200, created)
          },
        },
      })
      const { router } = renderAt("/settings")
      const bar = await topbar()

      await userEvent.click(
        within(bar).getByRole("button", { name: "New task" })
      )
      const dialog = await screen.findByRole("dialog", { name: "New task" })
      const title = within(dialog).getByRole("textbox", { name: "Title" })
      await waitFor(() => expect(title).toHaveFocus())
      await userEvent.type(title, "Call the bank{Enter}")

      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/tasks/77")
      )
      const post = requests.find((request) => request.method === "POST")
      expect(await post!.json()).toEqual({
        title: "Call the bank",
        priority: 3,
      })
      expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull()
    })

    it("does not send an empty title", async () => {
      const { requests } = stubTasks([])
      renderAt("/settings")
      const bar = await topbar()

      await userEvent.click(
        within(bar).getByRole("button", { name: "New task" })
      )
      const dialog = await screen.findByRole("dialog", { name: "New task" })
      await userEvent.type(
        within(dialog).getByRole("textbox", { name: "Title" }),
        "   {Enter}"
      )

      expect(
        within(dialog).getByRole("button", { name: "Create" })
      ).toBeDisabled()
      expect(requests.some((request) => request.method === "POST")).toBe(false)
    })
  })
})
