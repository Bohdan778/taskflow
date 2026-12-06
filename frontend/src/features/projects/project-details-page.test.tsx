import { screen, waitFor, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { renderProjects, stubProjects } from "@/test/projects"
import { apiError } from "@/test/render-app"
import { allowSlowBoardRenders, project, task } from "@/test/tasks"

allowSlowBoardRenders()

const work = project({
  id: 2,
  name: "Work",
  description: "Office things",
  color: "#22c55e",
})
const home = project({ id: 3, name: "Home" })

describe("Project page", () => {
  it("shows the project and only its tasks", async () => {
    stubProjects([work, home], {
      tasks: [
        task({ title: "Report", project_id: 2, status: "todo" }),
        task({ title: "Review", project_id: 2, status: "done" }),
        task({ title: "Dishes", project_id: 3 }),
        task({ title: "Loose", project_id: null }),
      ],
    })
    renderProjects("/projects/2")

    expect(
      await screen.findByRole("heading", { level: 1, name: "Work" })
    ).toBeVisible()
    expect(screen.getByText("Office things")).toBeVisible()
    expect(screen.getByText("Color: Green")).toBeInTheDocument()
    const table = await screen.findByRole("table", { name: "Tasks" })
    expect(within(table).getByRole("link", { name: "Report" })).toBeVisible()
    expect(within(table).getByRole("link", { name: "Review" })).toBeVisible()
    expect(within(table).queryByText("Dishes")).not.toBeInTheDocument()
    expect(within(table).queryByText("Loose")).not.toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe("Work · TaskFlow"))
  })

  it("links to the board filtered by the project", async () => {
    stubProjects([work])
    renderProjects("/projects/2")

    expect(
      await screen.findByRole("link", { name: "Open on board" })
    ).toHaveAttribute("href", "/tasks?project=2")
    expect(
      screen.getByRole("link", { name: "Back to projects" })
    ).toHaveAttribute("href", "/projects")
  })

  it("says when the project has no tasks", async () => {
    stubProjects([work], { tasks: [task({ project_id: 3 })] })
    renderProjects("/projects/2")

    expect(
      await screen.findByRole("heading", { name: "No tasks in this project" })
    ).toBeVisible()
    expect(screen.queryByRole("table")).not.toBeInTheDocument()
  })

  it("marks an archived project", async () => {
    stubProjects([project({ id: 4, name: "Old", status: "archived" })])
    renderProjects("/projects/4")

    const heading = await screen.findByRole("heading", { level: 1 })
    expect(heading).toHaveTextContent("Old")
    expect(screen.getByText("Archived")).toBeVisible()
  })

  it("says so when the project does not exist", async () => {
    stubProjects([work], {
      extra: {
        "GET /api/v1/projects/999": () =>
          apiError(404, "not_found", "Project not found"),
      },
    })
    renderProjects("/projects/999")

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Project not found",
      })
    ).toBeVisible()
    expect(
      screen.getByRole("link", { name: "Back to projects" })
    ).toHaveAttribute("href", "/projects")
  })

  it.each(["abc", "0", "2.5", "-2"])(
    "treats /projects/%s as not found without asking the server",
    async (id) => {
      const { fetchMock } = stubProjects([work])
      renderProjects(`/projects/${id}`)

      expect(
        await screen.findByRole("heading", {
          level: 1,
          name: "Project not found",
        })
      ).toBeVisible()
      const paths = fetchMock.mock.calls.map(
        ([request]) => new URL((request as Request).url).pathname
      )
      expect(
        paths.filter((path) => path.startsWith("/api/v1/projects/"))
      ).toEqual([])
    }
  )
})
