import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { renderProjects, stubProjects } from "@/test/projects"
import { apiError } from "@/test/render-app"
import { allowSlowBoardRenders, project, task } from "@/test/tasks"

allowSlowBoardRenders()

const work = project({ id: 2, name: "Work" })
const old = project({ id: 4, name: "Old stuff", status: "archived" })

async function choose(projectName: string, item: string) {
  await userEvent.click(
    await screen.findByRole("button", { name: `Actions for "${projectName}"` })
  )
  await userEvent.click(await screen.findByRole("menuitem", { name: item }))
}

function list(name: string) {
  return screen.queryByRole("list", { name })
}

describe("Archive and restore", () => {
  it("archives an active project", async () => {
    const { writes } = stubProjects([work])
    renderProjects()

    await choose("Work", "Archive")

    const archived = await screen.findByRole("list", {
      name: "Archived projects",
    })
    expect(within(archived).getByRole("link", { name: "Work" })).toBeVisible()
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: "/api/v1/projects/2",
        body: { status: "archived" },
      },
    ])
    expect(screen.getByText('Archived "Work"')).toHaveAttribute(
      "role",
      "status"
    )
    // The card moved: its menu button is a new one, and it has focus.
    await waitFor(() =>
      expect(
        within(archived).getByRole("button", { name: 'Actions for "Work"' })
      ).toHaveFocus()
    )
  })

  it("restores an archived project", async () => {
    const { writes } = stubProjects([work, old])
    renderProjects()

    await choose("Old stuff", "Restore")

    await waitFor(() => expect(list("Archived projects")).toBeNull())
    const active = screen.getByRole("list", { name: "Active projects" })
    expect(
      within(active).getByRole("link", { name: "Old stuff" })
    ).toBeVisible()
    expect(writes[0].body).toEqual({ status: "active" })
    expect(screen.getByText('Restored "Old stuff"')).toBeInTheDocument()
  })

  it("offers only the move that applies", async () => {
    stubProjects([work])
    renderProjects()

    await userEvent.click(
      await screen.findByRole("button", { name: 'Actions for "Work"' })
    )
    const menu = await screen.findByRole("menu")
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent)
    ).toEqual(["Edit", "Archive", "Delete"])
  })

  it("shows a refused archive on the page", async () => {
    stubProjects([work], {
      refuse: {
        PATCH: () => apiError(500, "internal_error", "Internal server error"),
      },
    })
    renderProjects()

    await choose("Work", "Archive")

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent('Could not archive "Work"')
    expect(alert).toHaveTextContent("Something went wrong. Try again.")
    const active = screen.getByRole("list", { name: "Active projects" })
    expect(within(active).getByRole("link", { name: "Work" })).toBeVisible()
  })
})

describe("Delete", () => {
  it("asks first, and Keep project keeps it", async () => {
    const { writes } = stubProjects([work])
    renderProjects()

    await choose("Work", "Delete")
    const confirm = await screen.findByRole("alertdialog", {
      name: 'Delete "Work"?',
    })
    expect(confirm).toHaveTextContent("Its tasks stay, without a project.")
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Keep project" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(writes).toEqual([])
    expect(screen.getByRole("link", { name: "Work" })).toBeVisible()
  })

  it("deletes the project; its tasks stay, without it", async () => {
    const mine = task({ id: 7, title: "Report", project_id: 2 })
    const { writes, requests } = stubProjects([work], { tasks: [mine] })
    const { queryClient } = renderProjects()

    expect(await screen.findByText("1 to do · 0 in progress · 0 done"))
    const taskLoads = requests.filter((r) =>
      r.url.includes("/api/v1/tasks")
    ).length
    await choose("Work", "Delete")
    const confirm = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete project" })
    )

    expect(await screen.findByRole("heading", { name: "No projects yet" }))
    expect(writes).toEqual([
      { method: "DELETE", path: "/api/v1/projects/2", body: undefined },
    ])
    expect(screen.getByText('Deleted "Work"')).toHaveAttribute("role", "status")
    // The board is loaded again: the task is there, without a project.
    await waitFor(() =>
      expect(
        requests.filter((r) => r.url.includes("/api/v1/tasks")).length
      ).toBeGreaterThan(taskLoads)
    )
    await waitFor(() =>
      expect(
        queryClient
          .getQueryData<{ id: number; project_id: number | null }[]>([
            "tasks",
            "board",
          ])
          ?.find((t) => t.id === 7)?.project_id
      ).toBeNull()
    )
  })

  it("does not show the deleted project when its page is opened again", async () => {
    // Its page was seen before the delete; a bookmark or the history can
    // lead back to it.
    const { stallReads } = stubProjects([work])
    const { router } = renderProjects("/projects/2")
    expect(
      await screen.findByRole("heading", { level: 1, name: "Work" })
    ).toBeVisible()
    await act(() => router.navigate("/projects"))

    await choose("Work", "Delete")
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete project",
      })
    )
    expect(
      await screen.findByRole("heading", { name: "No projects yet" })
    ).toBeVisible()

    // The server is slow to say the project is gone: until then the page
    // must not show it.
    stallReads()
    await act(() => router.navigate("/projects/2"))
    expect(
      await screen.findByRole("link", { name: "Back to projects" })
    ).toBeVisible()
    expect(
      screen.queryByRole("heading", { level: 1, name: "Work" })
    ).not.toBeInTheDocument()
  })

  it("puts focus on the page heading once the card is gone", async () => {
    stubProjects([work, project({ id: 3, name: "Home" })])
    renderProjects()

    await choose("Work", "Delete")
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete project",
      })
    )

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Work" })).toBeNull()
    )
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { level: 1, name: "Projects" })
      ).toHaveFocus()
    )
  })

  it("keeps the confirmation open with the error when the delete fails", async () => {
    stubProjects([work], {
      refuse: {
        DELETE: () => apiError(500, "internal_error", "Internal server error"),
      },
    })
    renderProjects()

    await choose("Work", "Delete")
    const confirm = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete project" })
    )

    expect(
      await within(confirm).findByText("Something went wrong. Try again.")
    ).toBeVisible()
    expect(screen.getByRole("alertdialog")).toBeInTheDocument()
  })
})

describe("Without waiting for the reload", () => {
  // The write is shown from the server's answer; the reload of projects and
  // the board that follows it may take long or never come back.
  async function loaded() {
    expect(
      await screen.findAllByText("0 to do · 0 in progress · 0 done")
    ).not.toHaveLength(0)
  }

  it("moves an archived card and gives its menu focus", async () => {
    const { stallReads, loads } = stubProjects([work])
    renderProjects()
    await loaded()
    stallReads()
    const before = loads("/api/v1/projects")

    await choose("Work", "Archive")

    const archived = await screen.findByRole("list", {
      name: "Archived projects",
    })
    await waitFor(() =>
      expect(
        within(archived).getByRole("button", { name: 'Actions for "Work"' })
      ).toHaveFocus()
    )
    expect(screen.getByText('Archived "Work"')).toBeInTheDocument()
    // The projects still reload, in the background.
    expect(loads("/api/v1/projects")).toBeGreaterThan(before)
  })

  it("closes the confirmation and removes the deleted card", async () => {
    const { stallReads, loads } = stubProjects([work, old])
    renderProjects()
    await loaded()
    stallReads()
    const before = loads("/api/v1/projects")

    await choose("Work", "Delete")
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete project",
      })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(screen.queryByRole("link", { name: "Work" })).toBeNull()
    expect(screen.getByRole("link", { name: "Old stuff" })).toBeVisible()
    expect(screen.getByText('Deleted "Work"')).toBeInTheDocument()
    expect(loads("/api/v1/projects")).toBeGreaterThan(before)
  })
})
