import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { renderProjects, stubProjects } from "@/test/projects"
import { apiError, json } from "@/test/render-app"
import { allowSlowBoardRenders, project } from "@/test/tasks"

allowSlowBoardRenders()

async function openNew() {
  await userEvent.click(
    await screen.findByRole("button", { name: "New project" })
  )
  return screen.findByRole("dialog", { name: "New project" })
}

async function openEdit(name: string) {
  await userEvent.click(
    await screen.findByRole("button", { name: `Actions for "${name}"` })
  )
  await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }))
  return screen.findByRole("dialog", { name: "Edit project" })
}

describe("New project", () => {
  it("creates a project with the fields filled in", async () => {
    const { writes } = stubProjects([])
    renderProjects()

    const dialog = await openNew()
    await userEvent.type(within(dialog).getByLabelText("Name"), "  Garden  ")
    await userEvent.click(within(dialog).getByRole("radio", { name: "Green" }))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )

    expect(await screen.findByRole("link", { name: "Garden" })).toBeVisible()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/api/v1/projects",
        body: { name: "Garden", color: "#22c55e" },
      },
    ])
    expect(screen.getByText('Created "Garden"')).toHaveAttribute(
      "role",
      "status"
    )
  })

  it("sends the description when one is written", async () => {
    const { writes } = stubProjects([])
    renderProjects()

    const dialog = await openNew()
    await userEvent.type(within(dialog).getByLabelText("Name"), "Garden")
    await userEvent.type(
      within(dialog).getByLabelText("Description"),
      " Beds and trees "
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )

    await screen.findByRole("link", { name: "Garden" })
    expect(writes[0].body).toEqual({
      name: "Garden",
      description: "Beds and trees",
    })
  })

  it("asks for a name before sending anything", async () => {
    const { writes } = stubProjects([])
    renderProjects()

    const dialog = await openNew()
    const name = within(dialog).getByLabelText("Name")
    await userEvent.type(name, "   ")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )

    expect(within(dialog).getByText("Enter a name.")).toBeVisible()
    expect(name).toHaveAttribute("aria-invalid", "true")
    expect(name).toHaveFocus()
    expect(writes).toEqual([])
  })

  it("keeps a name to 100 characters", async () => {
    const { writes } = stubProjects([])
    renderProjects()

    const dialog = await openNew()
    await userEvent.click(within(dialog).getByLabelText("Name"))
    await userEvent.paste("x".repeat(101))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )

    expect(
      within(dialog).getByText("Keep the name to 100 characters.")
    ).toBeVisible()
    expect(writes).toEqual([])
  })

  it("shows the server's refusal of the name at the field, keeping what was typed", async () => {
    stubProjects([], {
      refuse: {
        POST: () =>
          json(422, {
            error: {
              code: "validation_error",
              message: "Validation failed",
              details: [{ loc: ["body", "name"], msg: "Name is not allowed" }],
            },
          }),
      },
    })
    renderProjects()

    const dialog = await openNew()
    await userEvent.type(within(dialog).getByLabelText("Name"), "Garden")
    await userEvent.click(within(dialog).getByRole("radio", { name: "Teal" }))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )

    expect(await within(dialog).findByText("Name is not allowed")).toBeVisible()
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Garden")
    expect(within(dialog).getByRole("radio", { name: "Teal" })).toBeChecked()
  })

  it("shows any other failure in the dialog", async () => {
    stubProjects([], {
      refuse: {
        POST: () => apiError(500, "internal_error", "Internal server error"),
      },
    })
    renderProjects()

    const dialog = await openNew()
    await userEvent.type(within(dialog).getByLabelText("Name"), "Garden")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )

    expect(
      await within(dialog).findByText("Something went wrong. Try again.")
    ).toBeVisible()
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Garden")
  })
})

describe("While a save runs", () => {
  it("stays open until the server answers, then says what it did", async () => {
    let answer: (response: Response) => void = () => {}
    stubProjects([], {
      refuse: {
        POST: () => new Promise<Response>((resolve) => (answer = resolve)),
      },
    })
    renderProjects()

    const dialog = await openNew()
    await userEvent.type(within(dialog).getByLabelText("Name"), "Garden")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )
    expect(
      within(dialog).getByRole("button", { name: "Cancel" })
    ).toBeDisabled()
    await userEvent.keyboard("{Escape}")
    expect(screen.getByRole("dialog", { name: "New project" })).toBeVisible()

    answer(json(201, project({ id: 9, name: "Garden" })))

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(await screen.findByText('Created "Garden"')).toHaveAttribute(
      "role",
      "status"
    )
  })
})

describe("Edit project", () => {
  const work = project({
    id: 2,
    name: "Work",
    description: "Office things",
    color: "#123456",
  })

  it("starts from the project and sends only what changed", async () => {
    const { writes } = stubProjects([work])
    renderProjects()

    const dialog = await openEdit("Work")
    const name = within(dialog).getByLabelText("Name")
    expect(name).toHaveValue("Work")
    expect(within(dialog).getByLabelText("Description")).toHaveValue(
      "Office things"
    )
    expect(within(dialog).getByRole("radio", { name: "Custom" })).toBeChecked()

    await userEvent.clear(name)
    await userEvent.type(name, "Office")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    expect(await screen.findByRole("link", { name: "Office" })).toBeVisible()
    expect(writes).toEqual([
      { method: "PATCH", path: "/api/v1/projects/2", body: { name: "Office" } },
    ])
    expect(screen.getByText('Saved "Office"')).toHaveAttribute("role", "status")
  })

  it("reloads the projects but not the board", async () => {
    // Tasks carry only project_id: their project's name and color come
    // from the projects.
    const { loads } = stubProjects([work])
    renderProjects()
    expect(
      await screen.findByText("0 to do · 0 in progress · 0 done")
    ).toBeVisible()
    const projectLoads = loads("/api/v1/projects")
    const boardLoads = loads("/api/v1/tasks")

    const dialog = await openEdit("Work")
    await userEvent.type(within(dialog).getByLabelText("Name"), " 2")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    await waitFor(() =>
      expect(loads("/api/v1/projects")).toBeGreaterThan(projectLoads)
    )
    expect(await screen.findByRole("link", { name: "Work 2" })).toBeVisible()
    expect(loads("/api/v1/tasks")).toBe(boardLoads)
  })

  it("keeps a custom color tried against another and chosen again", async () => {
    const { writes } = stubProjects([work])
    renderProjects()

    const dialog = await openEdit("Work")
    await userEvent.click(within(dialog).getByRole("radio", { name: "Green" }))
    await userEvent.click(within(dialog).getByRole("radio", { name: "Custom" }))
    const name = within(dialog).getByLabelText("Name")
    await userEvent.clear(name)
    await userEvent.type(name, "Office")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0].body).toEqual({ name: "Office" })
  })

  it("clears the description and the color", async () => {
    const { writes } = stubProjects([work])
    renderProjects()

    const dialog = await openEdit("Work")
    await userEvent.clear(within(dialog).getByLabelText("Description"))
    await userEvent.click(
      within(dialog).getByRole("radio", { name: "No color" })
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0].body).toEqual({ description: null, color: null })
  })

  it("closes without a request when nothing changed", async () => {
    const { writes } = stubProjects([work])
    renderProjects()

    const dialog = await openEdit("Work")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(writes).toEqual([])
  })

  it("says so when the project is gone", async () => {
    stubProjects([work], {
      refuse: {
        PATCH: () => apiError(404, "not_found", "Project not found"),
      },
    })
    renderProjects()

    const dialog = await openEdit("Work")
    const name = within(dialog).getByLabelText("Name")
    await userEvent.type(name, " 2")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    expect(
      await within(dialog).findByText("This project no longer exists.")
    ).toBeVisible()
    expect(name).toHaveValue("Work 2")
  })
})

describe("Without waiting for the reload", () => {
  // The write is shown from the server's answer; the reload of projects and
  // the board that follows it may take long or never come back.
  async function loaded() {
    expect(
      await screen.findByText("0 to do · 0 in progress · 0 done")
    ).toBeVisible()
  }

  it("closes once a new project is created and shows its card", async () => {
    const { stallReads, loads } = stubProjects([
      project({ id: 2, name: "Work" }),
    ])
    renderProjects()
    await loaded()
    stallReads()
    const before = loads("/api/v1/projects")

    const dialog = await openNew()
    await userEvent.type(within(dialog).getByLabelText("Name"), "Garden")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create project" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    const active = screen.getByRole("list", { name: "Active projects" })
    expect(
      within(active)
        .getAllByRole("link")
        .map((link) => link.textContent)
    ).toEqual(["Work", "Garden"])
    // The projects still reload, in the background.
    expect(loads("/api/v1/projects")).toBeGreaterThan(before)
  })

  it("closes once a change is saved and shows it on the card", async () => {
    const { stallReads, loads } = stubProjects([
      project({ id: 2, name: "Work" }),
    ])
    renderProjects()
    await loaded()
    stallReads()
    const before = loads("/api/v1/projects")

    const dialog = await openEdit("Work")
    const name = within(dialog).getByLabelText("Name")
    await userEvent.clear(name)
    await userEvent.type(name, "Office")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(screen.getByRole("link", { name: "Office" })).toBeVisible()
    expect(screen.getByText('Saved "Office"')).toBeInTheDocument()
    expect(loads("/api/v1/projects")).toBeGreaterThan(before)
  })
})
