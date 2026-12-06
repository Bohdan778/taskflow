import { screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { renderApp } from "@/test/render-app"
import { allowSlowBoardRenders, project, stubTasks, task } from "@/test/tasks"

allowSlowBoardRenders()

const work = project({
  id: 2,
  name: "Work",
  description: "Office things",
  color: "#22c55e",
})
const home = project({ id: 3, name: "Home" })
const old = project({ id: 4, name: "Old stuff", status: "archived" })

function renderProjects() {
  return renderApp("/projects", { token: "tok" })
}

describe("Projects page", () => {
  it("lists the active projects with their task counts", async () => {
    stubTasks(
      [
        task({ project_id: 2, status: "todo" }),
        task({ project_id: 2, status: "todo" }),
        task({ project_id: 2, status: "done" }),
        task({ project_id: 3, status: "in_progress" }),
        task({ project_id: null }),
      ],
      { projects: [work, home, old] }
    )
    renderProjects()

    const active = await screen.findByRole("list", { name: "Active projects" })
    const cards = within(active).getAllByRole("listitem")
    expect(cards).toHaveLength(2)
    expect(
      within(cards[0]).getByRole("link", { name: "Work" })
    ).toHaveAttribute("href", "/projects/2")
    expect(cards[0]).toHaveTextContent("Office things")
    expect(cards[0]).toHaveTextContent("Green")
    expect(
      await within(cards[0]).findByText("2 to do · 0 in progress · 1 done")
    ).toBeVisible()
    expect(cards[1]).toHaveTextContent("0 to do · 1 in progress · 0 done")
    expect(screen.getByRole("heading", { level: 1, name: "Projects" }))
  })

  it("puts archived projects under Archived", async () => {
    stubTasks([], { projects: [work, old] })
    renderProjects()

    const archived = await screen.findByRole("list", {
      name: "Archived projects",
    })
    expect(
      screen.getByRole("heading", { level: 2, name: "Archived" })
    ).toBeVisible()
    expect(
      within(archived).getByRole("link", { name: "Old stuff" })
    ).toHaveAttribute("href", "/projects/4")
    const active = screen.getByRole("list", { name: "Active projects" })
    expect(within(active).queryByText("Old stuff")).not.toBeInTheDocument()
  })

  it("has no Archived section without archived projects", async () => {
    stubTasks([], { projects: [work] })
    renderProjects()

    await screen.findByRole("link", { name: "Work" })
    expect(
      screen.queryByRole("heading", { name: "Archived" })
    ).not.toBeInTheDocument()
  })

  it("says so when there are no projects yet", async () => {
    stubTasks([], { projects: [] })
    renderProjects()

    expect(
      await screen.findByRole("heading", { name: "No projects yet" })
    ).toBeVisible()
    expect(
      screen.getAllByRole("button", { name: "New project" }).length
    ).toBeGreaterThan(0)
  })

  it("shows only archived projects when every one is archived", async () => {
    stubTasks([], { projects: [old] })
    renderProjects()

    expect(
      await screen.findByRole("list", { name: "Archived projects" })
    ).toBeVisible()
    expect(screen.getByText("No active projects")).toBeVisible()
  })
})
