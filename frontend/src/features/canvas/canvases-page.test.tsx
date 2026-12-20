import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { canvas, renderCanvases, stubCanvases } from "@/test/canvas"
import { apiError, json } from "@/test/render-app"
import { allowSlowBoardRenders } from "@/test/tasks"

allowSlowBoardRenders()

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString()

const launch = canvas({
  id: 1,
  name: "TaskFlow launch",
  description: "What ships first",
  items_count: 24,
  updated_at: minutesAgo(5),
  preview: [
    { kind: "task", x: 0, y: 0, width: 240, height: 96 },
    { kind: "task", x: 280, y: 0, width: 240, height: 96 },
  ],
})
const learning = canvas({
  id: 2,
  name: "Learning plan",
  items_count: 1,
  updated_at: "2025-03-05T10:00:00Z",
})

async function cards() {
  const list = await screen.findByRole("list", { name: "Canvases" })
  return within(list).getAllByRole("listitem")
}

async function choose(name: string, item: string) {
  await userEvent.click(
    await screen.findByRole("button", { name: `Actions for "${name}"` })
  )
  await userEvent.click(await screen.findByRole("menuitem", { name: item }))
}

describe("Canvas list", () => {
  it("shows each canvas with its count and when it was edited", async () => {
    stubCanvases([learning, launch])
    renderCanvases()

    const [first, second] = await cards()
    expect(
      screen.getByRole("heading", { level: 1, name: "Canvas" })
    ).toBeVisible()
    expect(first).toHaveTextContent("TaskFlow launch")
    expect(first).toHaveTextContent("What ships first")
    expect(first).toHaveTextContent("24 items · Edited 5 minutes ago")
    expect(second).toHaveTextContent("1 item · Edited 5 Mar 2025")
    // The preview draws one shape per item and is decoration only.
    const preview = within(first).getByTestId("canvas-preview")
    expect(preview).toHaveAttribute("aria-hidden", "true")
    expect(preview.querySelectorAll("svg > g")).toHaveLength(2)
  })

  it("explains Canvas and offers the first one when there is none", async () => {
    stubCanvases([])
    renderCanvases()

    expect(
      await screen.findByRole("heading", { name: "No canvases yet" })
    ).toBeVisible()
    await userEvent.click(
      screen.getByRole("button", { name: "Create your first canvas" })
    )
    expect(
      await screen.findByRole("dialog", { name: "New canvas" })
    ).toBeVisible()
  })

  it("says so when the list cannot be loaded", async () => {
    stubCanvases([], {
      list: () => apiError(500, "internal_error", "Server error"),
    })
    renderCanvases()

    expect(
      await screen.findByRole("heading", { name: "Could not load canvases" })
    ).toBeVisible()
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible()
  })
})

describe("New canvas", () => {
  it("creates a canvas and puts it first", async () => {
    const { writes } = stubCanvases([launch])
    renderCanvases()
    await cards()

    await userEvent.click(
      screen.getAllByRole("button", { name: /New canvas/ })[0]
    )
    const dialog = await screen.findByRole("dialog", { name: "New canvas" })
    await userEvent.type(within(dialog).getByLabelText("Name"), "  Ideas  ")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(writes).toEqual([
      { method: "POST", path: "/api/v1/canvases", body: { name: "Ideas" } },
    ])
    const [first] = await cards()
    expect(first).toHaveTextContent("Ideas")
    expect(first).toHaveTextContent("0 items · Edited just now")
    expect(screen.getByText('Created "Ideas"')).toHaveAttribute(
      "role",
      "status"
    )
  })

  it("asks for a name of at most 100 characters", async () => {
    const { writes } = stubCanvases([])
    renderCanvases()

    await userEvent.click(
      await screen.findByRole("button", { name: "Create your first canvas" })
    )
    const dialog = await screen.findByRole("dialog", { name: "New canvas" })
    const name = within(dialog).getByLabelText("Name")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )
    expect(within(dialog).getByText("Enter a name.")).toBeVisible()
    expect(name).toHaveFocus()

    await userEvent.click(name)
    await userEvent.paste("x".repeat(101))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )
    expect(
      within(dialog).getByText("Keep the name to 100 characters.")
    ).toBeVisible()
    expect(writes).toEqual([])
  })

  it("shows the server's message at the limit of 100 canvases", async () => {
    stubCanvases([launch], {
      refuse: {
        POST: () =>
          apiError(
            409,
            "canvas_limit",
            "You can have at most 100 canvases: delete one to make another"
          ),
      },
    })
    renderCanvases()
    await cards()

    await userEvent.click(
      screen.getAllByRole("button", { name: /New canvas/ })[0]
    )
    const dialog = await screen.findByRole("dialog", { name: "New canvas" })
    await userEvent.type(within(dialog).getByLabelText("Name"), "One more")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )

    expect(
      await within(dialog).findByText(
        "You can have at most 100 canvases: delete one to make another"
      )
    ).toBeVisible()
  })
})

describe("Canvas menu", () => {
  it("renames a canvas, sending only what changed", async () => {
    const { writes } = stubCanvases([learning, launch])
    renderCanvases()

    await choose("Learning plan", "Rename")
    const dialog = await screen.findByRole("dialog", { name: "Rename canvas" })
    const name = within(dialog).getByLabelText("Name")
    expect(name).toHaveValue("Learning plan")
    await userEvent.clear(name)
    await userEvent.type(name, "Study plan")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: "/api/v1/canvases/2",
        body: { name: "Study plan" },
      },
    ])
    // Changed last, so first.
    const [first] = await cards()
    expect(first).toHaveTextContent("Study plan")
    expect(screen.getByText('Saved "Study plan"')).toBeInTheDocument()
  })

  it("says so when the canvas to rename is gone", async () => {
    stubCanvases([launch], {
      refuse: { PATCH: () => apiError(404, "not_found", "Canvas not found") },
    })
    renderCanvases()

    await choose("TaskFlow launch", "Rename")
    const dialog = await screen.findByRole("dialog", { name: "Rename canvas" })
    await userEvent.type(within(dialog).getByLabelText("Name"), "!")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )

    expect(
      await within(dialog).findByText("This canvas no longer exists.")
    ).toBeVisible()
  })

  it("duplicates a canvas and gives the copy's menu focus", async () => {
    const { writes } = stubCanvases([launch])
    renderCanvases()

    await choose("TaskFlow launch", "Duplicate")

    await waitFor(async () => expect(await cards()).toHaveLength(2))
    const [first] = await cards()
    expect(first).toHaveTextContent("TaskFlow launch (copy)")
    expect(first).toHaveTextContent("24 items")
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/api/v1/canvases/1/duplicate",
        body: undefined,
      },
    ])
    expect(
      screen.getByText(
        'Duplicated "TaskFlow launch" as "TaskFlow launch (copy)"'
      )
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        within(first).getByRole("button", {
          name: 'Actions for "TaskFlow launch (copy)"',
        })
      ).toHaveFocus()
    )
  })

  it("says why a duplicate failed", async () => {
    stubCanvases([launch], {
      refuse: {
        DUPLICATE: () =>
          apiError(
            409,
            "canvas_limit",
            "You can have at most 100 canvases: delete one to make another"
          ),
      },
    })
    renderCanvases()

    await choose("TaskFlow launch", "Duplicate")

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent('Could not duplicate "TaskFlow launch"')
    expect(alert).toHaveTextContent("You can have at most 100 canvases")
  })

  it("deletes a canvas after asking, saying the tasks stay", async () => {
    const { writes } = stubCanvases([learning, launch])
    renderCanvases()

    await choose("Learning plan", "Delete")
    const dialog = await screen.findByRole("alertdialog", {
      name: 'Delete "Learning plan"?',
    })
    expect(dialog).toHaveTextContent("Your tasks stay.")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete canvas" })
    )

    await waitFor(async () => expect(await cards()).toHaveLength(1))
    expect(writes).toEqual([
      { method: "DELETE", path: "/api/v1/canvases/2", body: undefined },
    ])
    expect(screen.getByText('Deleted "Learning plan"')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus()
    )
  })

  it("keeps the canvas on Keep canvas", async () => {
    const { writes } = stubCanvases([launch])
    renderCanvases()

    await choose("TaskFlow launch", "Delete")
    await userEvent.click(
      await screen.findByRole("button", { name: "Keep canvas" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(await cards()).toHaveLength(1)
    expect(writes).toEqual([])
  })
})

describe("Canvas dialog checks", () => {
  async function openNew() {
    await userEvent.click(
      await screen.findByRole("button", { name: "Create your first canvas" })
    )
    return screen.findByRole("dialog", { name: "New canvas" })
  }

  it("counts the name in characters, as the server does", async () => {
    const { writes } = stubCanvases([])
    renderCanvases()
    const dialog = await openNew()
    const name = within(dialog).getByLabelText("Name")

    // 100 emoji are 200 UTF-16 units but 100 characters.
    await userEvent.click(name)
    await userEvent.paste("🎨".repeat(101))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )
    expect(
      within(dialog).getByText("Keep the name to 100 characters.")
    ).toBeVisible()

    await userEvent.clear(name)
    await userEvent.paste("🎨".repeat(100))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0].body).toEqual({ name: "🎨".repeat(100) })
  })

  it("keeps the description to 5000 characters", async () => {
    const { writes } = stubCanvases([])
    renderCanvases()
    const dialog = await openNew()

    await userEvent.type(within(dialog).getByLabelText("Name"), "Ideas")
    await userEvent.click(within(dialog).getByLabelText("Description"))
    await userEvent.paste("x".repeat(5001))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )

    expect(
      within(dialog).getByText("Keep the description to 5000 characters.")
    ).toBeVisible()
    expect(within(dialog).getByLabelText("Description")).toHaveFocus()
    expect(writes).toEqual([])
  })

  it("shows the server's 422 under the field it is about", async () => {
    stubCanvases([], {
      refuse: {
        POST: () =>
          json(422, {
            error: {
              code: "validation_error",
              message: "Invalid request",
              details: [
                {
                  loc: ["body", "name"],
                  msg: "String should have at most 100 characters",
                },
              ],
            },
          }),
      },
    })
    renderCanvases()
    const dialog = await openNew()
    const name = within(dialog).getByLabelText("Name")

    await userEvent.type(name, "Ideas")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create canvas" })
    )

    expect(
      await within(dialog).findByText(
        "String should have at most 100 characters"
      )
    ).toBeVisible()
    expect(name).toHaveAttribute("aria-invalid", "true")
    expect(name).toHaveFocus()
  })
})

describe("Delete failures", () => {
  it("keeps the dialog and the card when the delete fails", async () => {
    stubCanvases([launch], {
      refuse: {
        DELETE: () => apiError(500, "internal_error", "Server error"),
      },
    })
    renderCanvases()

    await choose("TaskFlow launch", "Delete")
    const dialog = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete canvas" })
    )

    expect(
      await within(dialog).findByText("Something went wrong. Try again.")
    ).toBeVisible()
    expect(screen.getByRole("alertdialog")).toBeVisible()
    // Behind the modal dialog, so hidden from the accessibility tree.
    const list = screen.getByRole("list", { name: "Canvases", hidden: true })
    expect(
      within(list).getAllByRole("listitem", { hidden: true })
    ).toHaveLength(1)
  })

  it("acts on a canvas made in this visit", async () => {
    const { writes } = stubCanvases([launch])
    renderCanvases()

    await choose("TaskFlow launch", "Duplicate")
    await choose("TaskFlow launch (copy)", "Delete")
    await userEvent.click(
      await screen.findByRole("button", { name: "Delete canvas" })
    )

    await waitFor(async () => expect(await cards()).toHaveLength(1))
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
      "POST /api/v1/canvases/1/duplicate",
      "DELETE /api/v1/canvases/100",
    ])
  })
})

describe("A canvas that is already gone", () => {
  /**
   * "Learning plan" was deleted in another tab: `write` on it answers 404,
   * and the server no longer lists it.
   */
  function stubGone(write: "PATCH" | "DELETE" | "DUPLICATE") {
    const stub = stubCanvases([learning, launch], {
      refuse: {
        [write]: () => {
          const index = stub.canvases.findIndex((c) => c.id === 2)
          if (index >= 0) stub.canvases.splice(index, 1)
          return apiError(404, "not_found", "Canvas not found")
        },
      },
    })
  }

  it("takes its card out when a rename finds it gone", async () => {
    stubGone("PATCH")
    renderCanvases()

    await choose("Learning plan", "Rename")
    const dialog = await screen.findByRole("dialog", { name: "Rename canvas" })
    await userEvent.type(within(dialog).getByLabelText("Name"), "!")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" })
    )
    expect(
      await within(dialog).findByText("This canvas no longer exists.")
    ).toBeVisible()
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" })
    )

    await waitFor(async () => expect(await cards()).toHaveLength(1))
    expect((await cards())[0]).toHaveTextContent("TaskFlow launch")
  })

  it("takes its card out when a duplicate finds it gone", async () => {
    stubGone("DUPLICATE")
    renderCanvases()

    await choose("Learning plan", "Duplicate")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This canvas no longer exists."
    )
    await waitFor(async () => expect(await cards()).toHaveLength(1))
  })

  it("counts a delete of it as done", async () => {
    stubGone("DELETE")
    renderCanvases()

    await choose("Learning plan", "Delete")
    await userEvent.click(
      await screen.findByRole("button", { name: "Delete canvas" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(await cards()).toHaveLength(1)
    expect(screen.getByText('Deleted "Learning plan"')).toBeInTheDocument()
  })
})

describe("While a delete runs", () => {
  it("disables Keep canvas, which could not close the dialog", async () => {
    let answer: (response: Response) => void = () => {}
    stubCanvases([launch], {
      refuse: {
        DELETE: () => new Promise<Response>((resolve) => (answer = resolve)),
      },
    })
    renderCanvases()

    await choose("TaskFlow launch", "Delete")
    const dialog = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete canvas" })
    )

    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Keep canvas" })
      ).toBeDisabled()
    )
    answer(new Response(null, { status: 204 }))
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
  })
})

describe("Edited labels", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("keep up with the clock while the page stays open", async () => {
    // Only the clock and intervals: Testing Library waits on real timeouts.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"))
    stubCanvases([canvas({ id: 1, updated_at: "2026-12-20T11:59:50Z" })])
    renderCanvases()
    const [card] = await cards()
    expect(card).toHaveTextContent("Edited just now")

    act(() => {
      vi.setSystemTime(new Date("2026-12-20T12:03:00Z"))
      vi.advanceTimersByTime(60_000)
    })

    expect(card).toHaveTextContent("Edited 4 minutes ago")
  })
})
