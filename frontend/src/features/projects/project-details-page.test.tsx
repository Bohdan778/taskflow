import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { renderProjects, stubProjects } from "@/test/projects"
import { apiError, json } from "@/test/render-app"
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
    await waitFor(() =>
      expect(document.title).toBe("Project not found · TaskFlow")
    )
    expect(
      screen.getByRole("link", { name: "Back to projects" })
    ).toHaveAttribute("href", "/projects")
  })

  it.each(["abc", "0", "2.5", "-2", "2147483648"])(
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

describe("Project page actions", () => {
  async function choose(item: string) {
    await userEvent.click(
      await screen.findByRole("button", { name: 'Actions for "Work"' })
    )
    await userEvent.click(await screen.findByRole("menuitem", { name: item }))
  }

  it("renames the project from its page", async () => {
    stubProjects([work])
    renderProjects("/projects/2")

    await choose("Edit")
    const dialog = await screen.findByRole("dialog", { name: "Edit project" })
    const name = within(dialog).getByLabelText("Name")
    await userEvent.clear(name)
    await userEvent.type(name, "Office")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    expect(
      await screen.findByRole("heading", { level: 1, name: "Office" })
    ).toBeVisible()
    await waitFor(() => expect(document.title).toBe("Office · TaskFlow"))
  })

  it("shows the new name without waiting for the reload", async () => {
    const { stallReads } = stubProjects([work])
    renderProjects("/projects/2")
    expect(
      await screen.findByRole("heading", { level: 1, name: "Work" })
    ).toBeVisible()
    stallReads()

    await choose("Edit")
    const dialog = await screen.findByRole("dialog", { name: "Edit project" })
    const name = within(dialog).getByLabelText("Name")
    await userEvent.clear(name)
    await userEvent.type(name, "Office")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(
      screen.getByRole("heading", { level: 1, name: "Office" })
    ).toBeVisible()
  })

  it("keeps the saved name when an older load of the page comes back after it", async () => {
    // A reload of the project (e.g. on window focus) set out before the
    // save and answers after it, with the project as it was.
    let loads = 0
    let answerOld: () => void = () => {}
    stubProjects([work], {
      extra: {
        "GET /api/v1/projects/2": () => {
          loads += 1
          if (loads === 1) return json(200, work)
          return new Promise<Response>((resolve) => {
            answerOld = () => resolve(json(200, work))
          })
        },
      },
    })
    const { queryClient } = renderProjects("/projects/2")
    expect(
      await screen.findByRole("heading", { level: 1, name: "Work" })
    ).toBeVisible()
    void queryClient.refetchQueries({ queryKey: ["projects", "detail", 2] })
    await waitFor(() => expect(loads).toBe(2))

    await choose("Edit")
    const dialog = await screen.findByRole("dialog", { name: "Edit project" })
    const name = within(dialog).getByLabelText("Name")
    await userEvent.clear(name)
    await userEvent.type(name, "Office")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )
    expect(
      await screen.findByRole("heading", { level: 1, name: "Office" })
    ).toBeVisible()

    answerOld()

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(
      screen.getByRole("heading", { level: 1, name: "Office" })
    ).toBeVisible()
  })

  it("archives it: the page says so, and so does the board's filter", async () => {
    const { writes } = stubProjects([work])
    renderProjects("/projects/2")

    await choose("Archive")

    expect(await screen.findByText("Archived")).toBeVisible()
    expect(writes[0].body).toEqual({ status: "archived" })
    await userEvent.click(screen.getByRole("link", { name: "Open on board" }))
    const filter = await screen.findByRole("combobox", { name: "Project" })
    expect(
      within(filter).getByRole("option", { name: "Work (archived)" })
    ).toBeInTheDocument()
  })

  it("deletes it and goes back to the projects", async () => {
    const { writes } = stubProjects([work, home])
    const { router } = renderProjects("/projects/2")

    await choose("Delete")
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete project",
      })
    )

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects")
    )
    expect(await screen.findByRole("link", { name: "Home" })).toBeVisible()
    expect(screen.queryByRole("link", { name: "Work" })).not.toBeInTheDocument()
    expect(writes).toEqual([
      { method: "DELETE", path: "/api/v1/projects/2", body: undefined },
    ])
    expect(await screen.findByText('Deleted "Work"')).toHaveAttribute(
      "role",
      "status"
    )
    // Back does not return to the deleted project's page.
    expect(router.state.historyAction).toBe("REPLACE")
  })

  it("does not flash Project not found before leaving", async () => {
    stubProjects([work])
    renderProjects("/projects/2")

    await choose("Delete")
    const seen: string[] = []
    const observer = new MutationObserver(() => {
      if (screen.queryByRole("heading", { name: "Project not found" })) {
        seen.push("not found")
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete project",
      })
    )
    await screen.findByRole("heading", { level: 1, name: "Projects" })
    observer.disconnect()
    expect(seen).toEqual([])
  })

  it("does not show the project when its page is opened again after the delete", async () => {
    const { stallReads } = stubProjects([work, home])
    const { router } = renderProjects("/projects/2")

    await choose("Delete")
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete project",
      })
    )
    expect(await screen.findByRole("link", { name: "Home" })).toBeVisible()

    // A bookmark leads back; the server is slow to say the project is gone,
    // and until then the page must not show it.
    stallReads()
    await act(() => router.navigate("/projects/2"))
    expect(
      await screen.findByRole("link", { name: "Back to projects" })
    ).toBeVisible()
    expect(
      screen.queryByRole("heading", { level: 1, name: "Work" })
    ).not.toBeInTheDocument()
  })
})
