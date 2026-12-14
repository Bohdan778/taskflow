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

import { habit, renderHabits, stubHabits, stubRowGeometry } from "@/test/habits"
import { apiError, json } from "@/test/render-app"
import { allowSlowBoardRenders } from "@/test/tasks"

allowSlowBoardRenders()

beforeEach(() => {
  // 00:30 on Wednesday the 9th in Kyiv (the user's timezone), still the 8th
  // in UTC: the page's today is the user's.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-08T22:30:00Z") })
})

afterEach(() => {
  vi.useRealTimers()
})

const read = habit({
  id: 1,
  name: "Read",
  description: "Ten pages",
  days: ["2026-12-07", "2026-12-08"],
})
const run = habit({ id: 2, name: "Run" })

/** The Week tab (`?tab=week`), with `search` such as "?to=2026-12-02". */
function renderWeek(search = "") {
  return renderHabits(`?tab=week${search.replace("?", "&")}`)
}

/** A habit's row of the week's table, found by its drag handle. */
async function card(name: string) {
  const table = await screen.findByRole("table", { name: "Habits by day" })
  const handle = await within(table).findByRole("button", {
    name: `Move ${name}`,
  })
  return handle.closest("tr")!
}

/** The habits of the table, top first. */
function rowNames() {
  const table = screen.getByRole("table", { name: "Habits by day" })
  return within(table)
    .getAllByRole("button", { name: /^Move / })
    .map((handle) => handle.getAttribute("aria-label")!.slice("Move ".length))
}

/** The toggles of a habit's days, Monday first, by their accessible names. */
function dayNames(item: HTMLElement) {
  return within(item)
    .getAllByRole("button", { pressed: undefined })
    .filter((button) => button.hasAttribute("aria-pressed"))
    .map((button) => button.getAttribute("aria-label"))
}

function day(item: HTMLElement, label: string) {
  return within(item).getByRole("button", { name: label })
}

/** The page's live region: dnd-kit has one of its own. */
function announced() {
  return screen.getAllByRole("status").find((region) => region.tagName === "P")!
}

/** Chooses `item` in the menu of the habit's row. */
async function choose(name: string, item: string) {
  await userEvent.click(
    screen.getByRole("button", { name: `Actions for ${name}` })
  )
  await userEvent.click(await screen.findByRole("menuitem", { name: item }))
}

describe("Habits page, Week tab", () => {
  it("lists the habits with their current and longest streaks", async () => {
    stubHabits([read, run], {
      streaks: { 1: { current: 2, longest: 9 }, 2: { current: 0, longest: 1 } },
    })
    renderWeek()

    // The list brings the streaks: they show with the habit, no request
    // per habit (#178).
    const first = await card("Read")
    expect(first).toHaveTextContent("Ten pages")
    expect(first).toHaveTextContent("Current streak:2 days")
    expect(first).toHaveTextContent("Longest streak:9 days")
    const second = await card("Run")
    expect(second).toHaveTextContent("Current streak:0 days")
    expect(second).toHaveTextContent("Longest streak:1 day")
    expect(rowNames()).toEqual(["Read", "Run"])
  })

  it("shows a weekly habit's streaks in weeks", async () => {
    stubHabits(
      [
        habit({
          id: 3,
          name: "Swim",
          frequency_type: "weekly_count",
          frequency_value: 2,
          streak_unit: "week",
          days: ["2026-12-07"],
        }),
      ],
      { streaks: { 3: { current: 3, longest: 1 } } }
    )
    renderWeek()

    const item = await card("Swim")
    expect(item).toHaveTextContent("Current streak:3 weeks")
    expect(item).toHaveTextContent("Longest streak:1 week")
    expect(within(item).getByText("1 of 2 this week")).toBeInTheDocument()
    expect(
      within(item).getByRole("progressbar", { hidden: true })
    ).toHaveAttribute("aria-valuenow", "50")
  })

  it("loads every habit's streaks with one request", async () => {
    const { requests } = stubHabits([read, run], {
      streaks: { 1: { current: 2, longest: 9 }, 2: { current: 0, longest: 1 } },
    })
    renderWeek()
    await card("Run")

    // A request per habit (/habits/{id}/stats) is what #178 removed.
    expect(requests().filter((request) => request.includes("/habits"))).toEqual(
      ["GET /api/v1/habits"]
    )
  })

  it("shows Monday to Sunday of this week, marked days pressed", async () => {
    stubHabits([read])
    renderWeek()

    const item = await card("Read")
    // The days to come are there, not to be marked yet.
    expect(dayNames(item)).toEqual([
      "Read, Mon, 7 December",
      "Read, Tue, 8 December",
      "Read, Wed, 9 December",
    ])
    expect(
      within(item).getByText("Read, Thu, 10 December, not yet")
    ).toBeInTheDocument()
    expect(
      within(item).getByText("Read, Sun, 13 December, not yet")
    ).toBeInTheDocument()
    expect(day(item, "Read, Tue, 8 December")).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    const today = day(item, "Read, Wed, 9 December")
    expect(today).toHaveAttribute("aria-pressed", "false")
    expect(today).toHaveAttribute("aria-current", "date")
    expect(within(item).getByText("2 of 7 this week")).toBeInTheDocument()
    expect(screen.getByText("7 – 13 Dec 2026")).toBeVisible()
  })

  it("marks a day off with its own name", async () => {
    stubHabits([
      habit({
        id: 4,
        name: "Gym",
        frequency_type: "weekdays",
        // Monday and Wednesday.
        frequency_value: 0b0000101,
      }),
    ])
    renderWeek()

    const item = await card("Gym")
    expect(dayNames(item)).toEqual([
      "Gym, Mon, 7 December",
      "Gym, Tue, 8 December, day off",
      "Gym, Wed, 9 December",
    ])
  })

  it("counts the habits done each day", async () => {
    stubHabits([
      read,
      habit({ id: 2, name: "Run", days: ["2026-12-08"] }),
      habit({
        id: 4,
        name: "Gym",
        frequency_type: "weekdays",
        frequency_value: 0b0000101,
        // A mark on a day off counts for neither number.
        days: ["2026-12-08"],
      }),
    ])
    renderWeek()
    await card("Gym")

    const totals = screen
      .getByRole("rowheader", { name: "Done" })
      .closest("tr")!
    // Gym is not due on Tuesday; the days to come have no count.
    expect(within(totals).getByText("0 of 3 done")).toBeInTheDocument()
    expect(within(totals).getByText("2 of 2 done")).toBeInTheDocument()
    expect(within(totals).queryAllByText(/done$/)).toHaveLength(3)
  })

  it("counts a habit as due from the day it was made", async () => {
    stubHabits([
      read,
      // Noon on Tuesday the 8th in Kyiv.
      habit({ id: 2, name: "Run", created_at: "2026-12-08T10:00:00Z" }),
    ])
    renderWeek()
    await card("Run")

    const totals = screen
      .getByRole("rowheader", { name: "Done" })
      .closest("tr")!
    expect(
      within(totals)
        .getAllByText(/ done$/)
        .map((cell) => cell.textContent)
    ).toEqual(["1 of 1 done", "1 of 2 done", "0 of 2 done"])
  })

  it("steps a week back and returns to this week", async () => {
    stubHabits([read])
    const { router } = renderWeek()
    await card("Read")
    const next = screen.getByRole("button", { name: "Next week" })
    expect(next).toHaveAttribute("aria-disabled", "true")

    await userEvent.click(screen.getByRole("button", { name: "Previous week" }))
    expect(router.state.location.search).toBe("?tab=week&to=2026-11-30")
    const last = await card("Read")
    expect(dayNames(last)).toHaveLength(7)
    expect(dayNames(last)[0]).toBe("Read, Mon, 30 November")
    expect(next).not.toHaveAttribute("aria-disabled", "true")

    await userEvent.click(next)
    expect(router.state.location.search).toBe("?tab=week")
    const current = await card("Read")
    expect(dayNames(current)[2]).toBe("Read, Wed, 9 December")

    await userEvent.click(screen.getByRole("button", { name: "Previous week" }))
    await userEvent.click(screen.getByRole("button", { name: "This week" }))
    expect(router.state.location.search).toBe("?tab=week")
  })

  it("moves on to the next day at midnight where the user is", async () => {
    // 300 ms before midnight in Kyiv; the clock runs on from there.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-09T21:59:59.700Z"),
      shouldAdvanceTime: true,
    })
    const streaks = { 1: { current: 2, longest: 2 } }
    stubHabits([read], { streaks })
    renderWeek()
    const item = await card("Read")
    await waitFor(() => expect(item).toHaveTextContent("Current streak:2 days"))
    expect(dayNames(item)).toHaveLength(3)

    // An unmarked new day: the server's current streak may have ended.
    streaks[1] = { current: 0, longest: 2 }
    expect(
      await within(item).findByRole("button", {
        name: "Read, Thu, 10 December",
      })
    ).toHaveAttribute("aria-current", "date")
    await waitFor(() => expect(item).toHaveTextContent("Current streak:0 days"))
  })

  it("names both years of a week across New Year", async () => {
    stubHabits([read])
    renderWeek("?to=2026-01-03")

    const item = await card("Read")
    expect(screen.getByText("29 Dec 2025 – 4 Jan 2026")).toBeVisible()
    expect(dayNames(item)[2]).toBe("Read, Wed, 31 December 2025")
    expect(dayNames(item)[3]).toBe("Read, Thu, 1 January")
  })

  it.each(["?to=2026-12-20", "?to=nonsense", "?to=2026-02-30"])(
    "shows this week for %s",
    async (search) => {
      stubHabits([read])
      renderWeek(search)

      const item = await card("Read")
      expect(dayNames(item)[2]).toBe("Read, Wed, 9 December")
    }
  )

  it("says so when there are no habits yet", async () => {
    stubHabits([])
    renderWeek()

    expect(
      await screen.findByRole("heading", { name: "No habits yet" })
    ).toBeVisible()
  })
})

describe("ordering habits", () => {
  const swim = habit({ id: 3, name: "Swim" })

  it("moves a habit down with its menu and saves the order", async () => {
    const { bodies, writes } = stubHabits([read, run, swim])
    renderWeek()
    await card("Swim")

    await choose("Read", "Move down")

    await waitFor(() => expect(rowNames()).toEqual(["Run", "Read", "Swim"]))
    expect(writes).toEqual(["PUT /api/v1/habits/order"])
    expect(bodies).toEqual([{ ids: [2, 1, 3] }])
    expect(await announced()).toHaveTextContent('Moved "Read" to place 2 of 3')
  })

  it("sends moves one at a time and keeps the latest on screen", async () => {
    const sent: number[][] = []
    const answers: (() => void)[] = []
    const stub = stubHabits([read, run, swim], {
      override: {
        "PUT /api/v1/habits/order": async (request) => {
          const { ids } = (await request.json()) as { ids: number[] }
          sent.push(ids)
          await new Promise<void>((resolve) => answers.push(resolve))
          const byId = new Map(stub.habits.map((item) => [item.id, item]))
          stub.habits.splice(0, 3, ...ids.map((id) => byId.get(id)!))
          return new Response(null, { status: 204 })
        },
      },
    })
    renderWeek()
    await card("Swim")

    await choose("Read", "Move down")
    await choose("Read", "Move down")

    // Both moves show at once; the second waits for the first to be saved.
    await waitFor(() => expect(rowNames()).toEqual(["Run", "Swim", "Read"]))
    await waitFor(() => expect(sent).toEqual([[2, 1, 3]]))
    answers[0]()
    await waitFor(() =>
      expect(sent).toEqual([
        [2, 1, 3],
        [2, 3, 1],
      ])
    )
    // The first move's reload would bring back [2, 1, 3] over the second.
    expect(rowNames()).toEqual(["Run", "Swim", "Read"])
    answers[1]()
    await waitFor(() =>
      expect(announced()).toHaveTextContent('Moved "Read" to place 3 of 3')
    )
    expect(rowNames()).toEqual(["Run", "Swim", "Read"])
  })

  it("says so when an earlier of two moves fails", async () => {
    let calls = 0
    const answers: ((response: Response) => void)[] = []
    stubHabits([read, run, swim], {
      override: {
        "PUT /api/v1/habits/order": () => {
          calls += 1
          return new Promise<Response>((resolve) => answers.push(resolve))
        },
      },
    })
    renderWeek()
    await card("Swim")

    await choose("Read", "Move down")
    await choose("Swim", "Move up")
    await waitFor(() => expect(answers).toHaveLength(1))
    answers[0](apiError(500, "internal_error", "Server error"))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      'Could not move "Read"'
    )
    await waitFor(() => expect(calls).toBe(2))
  })

  it("drags a habit down with the keyboard", async () => {
    stubRowGeometry()
    onTestFinished(() => {
      // A drag left on would take the next test's Space as a drop.
      fireEvent.keyDown(document, { code: "Escape" })
      vi.restoreAllMocks()
    })
    const { bodies } = stubHabits([read, run, swim])
    renderWeek()
    await card("Swim")

    screen.getByRole("button", { name: "Move Read" }).focus()
    await userEvent.keyboard("[Space]")
    await userEvent.keyboard("[ArrowDown]")
    await userEvent.keyboard("[Space]")

    await waitFor(() => expect(bodies).toEqual([{ ids: [2, 1, 3] }]))
    await waitFor(() => expect(rowNames()).toEqual(["Run", "Read", "Swim"]))
    // dnd-kit's own live region.
    expect(
      screen
        .getAllByRole("status")
        .some((region) =>
          region.textContent?.includes('Dropped "Read" at place 2 of 3')
        )
    ).toBe(true)
  })

  it("offers no move past either end", async () => {
    stubHabits([read, run])
    renderWeek()
    await card("Run")

    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Read" })
    )
    expect(
      await screen.findByRole("menuitem", { name: "Move up" })
    ).toHaveAttribute("aria-disabled", "true")
    expect(
      screen.getByRole("menuitem", { name: "Move down" })
    ).not.toHaveAttribute("aria-disabled", "true")
  })

  it("puts the order back and says why when it is stale", async () => {
    stubHabits([read, run], {
      override: {
        "PUT /api/v1/habits/order": () =>
          apiError(409, "habit_order_stale", "The habits have changed"),
      },
    })
    renderWeek()
    await card("Run")

    await choose("Run", "Move up")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      'Could not move "Run"'
    )
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The habits changed elsewhere"
    )
    await waitFor(() => expect(rowNames()).toEqual(["Read", "Run"]))
  })
})

describe("archiving habits", () => {
  it("archives a habit, lists it in the archive and restores it last", async () => {
    const { bodies, writes } = stubHabits([read, run])
    renderWeek()
    await card("Run")

    await choose("Read", "Archive")

    await waitFor(() => expect(rowNames()).toEqual(["Run"]))
    expect(writes).toEqual(["PATCH /api/v1/habits/1"])
    expect(bodies).toEqual([{ archived: true }])
    expect(announced()).toHaveTextContent('Archived "Read"')
    // The menu's row is gone: focus is not left on <body>.
    expect(screen.getByRole("heading", { name: "Habits" })).toHaveFocus()

    const archive = screen.getByRole("button", { name: "Archived habits" })
    expect(archive).toHaveAttribute("aria-expanded", "false")
    await userEvent.click(archive)
    const list = await screen.findByRole("list", { name: "Archived habits" })
    expect(within(list).getByText("Read")).toBeVisible()

    await userEvent.click(
      within(list).getByRole("button", { name: "Restore Read" })
    )
    await waitFor(() => expect(rowNames()).toEqual(["Run", "Read"]))
    expect(announced()).toHaveTextContent('Restored "Read"')
    expect(await screen.findByText("No archived habits.")).toBeVisible()
  })

  it("puts an archived habit back in its place with Undo", async () => {
    const { bodies } = stubHabits([read, run])
    renderWeek()
    await card("Run")

    await choose("Read", "Archive")
    await waitFor(() => expect(rowNames()).toEqual(["Run"]))
    await userEvent.click(screen.getByRole("button", { name: "Undo" }))

    await waitFor(() => expect(rowNames()).toEqual(["Read", "Run"]))
    expect(bodies).toEqual([
      { archived: true },
      { archived: false },
      { ids: [1, 2] },
    ])
    expect(announced()).toHaveTextContent('Undone: Archived "Read"')
  })

  it("keeps a move made before Undo", async () => {
    const swim = habit({ id: 3, name: "Swim" })
    const { bodies } = stubHabits([read, run, swim])
    renderWeek()
    await card("Swim")

    await choose("Read", "Archive")
    await waitFor(() => expect(rowNames()).toEqual(["Run", "Swim"]))
    await choose("Swim", "Move up")
    await waitFor(() => expect(rowNames()).toEqual(["Swim", "Run"]))
    await userEvent.click(screen.getByRole("button", { name: "Undo" }))

    await waitFor(() => expect(rowNames()).toEqual(["Read", "Swim", "Run"]))
    expect(bodies.at(-1)).toEqual({ ids: [1, 3, 2] })
  })

  it("archives from Today too", async () => {
    stubHabits([read, run])
    renderHabits()
    await screen.findByText("Run")

    await choose("Read", "Archive")

    await waitFor(() =>
      expect(screen.queryByText("Read")).not.toBeInTheDocument()
    )
    expect(announced()).toHaveTextContent('Archived "Read"')
  })

  it("says so when archiving fails", async () => {
    stubHabits([read, run], {
      override: {
        "PATCH /api/v1/habits/1": () =>
          apiError(500, "internal_error", "Server error"),
      },
    })
    renderWeek()
    await card("Run")

    await choose("Read", "Archive")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      'Could not archive "Read"'
    )
    expect(rowNames()).toEqual(["Read", "Run"])
  })

  it("deletes an archived habit for good", async () => {
    const archived = habit({
      id: 5,
      name: "Paint",
      archived_at: "2026-12-01T10:00:00Z",
    })
    const { writes } = stubHabits([read, archived])
    renderWeek()
    await card("Read")
    await userEvent.click(
      screen.getByRole("button", { name: "Archived habits" })
    )
    const list = await screen.findByRole("list", { name: "Archived habits" })

    await userEvent.click(
      within(list).getByRole("button", { name: "Delete Paint" })
    )
    const dialog = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete habit" })
    )

    expect(await screen.findByText("No archived habits.")).toBeVisible()
    expect(writes).toEqual(["DELETE /api/v1/habits/5"])
  })
})

describe("adding and deleting habits", () => {
  it("creates a habit with a trimmed name", async () => {
    const { bodies } = stubHabits([])
    renderWeek()
    await screen.findByRole("heading", { name: "No habits yet" })

    await userEvent.click(screen.getByRole("button", { name: "New habit" }))
    const dialog = await screen.findByRole("dialog")
    await userEvent.type(within(dialog).getByLabelText("Name"), "  Stretch  ")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create habit" })
    )

    expect(await card("Stretch")).toBeVisible()
    expect(bodies).toEqual([
      {
        name: "Stretch",
        frequency_type: "daily",
        frequency_value: null,
        time_of_day: "anytime",
        target: 1,
        color: null,
        icon: null,
      },
    ])
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(screen.getByText('Created "Stretch"')).toBeInTheDocument()
  })

  it("asks for a name and sends nothing without one", async () => {
    const { writes } = stubHabits([])
    renderWeek()
    await screen.findByRole("heading", { name: "No habits yet" })

    await userEvent.click(screen.getByRole("button", { name: "New habit" }))
    const dialog = await screen.findByRole("dialog")
    await userEvent.type(within(dialog).getByLabelText("Name"), "   ")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create habit" })
    )

    expect(within(dialog).getByText("Enter a name.")).toBeVisible()
    expect(within(dialog).getByLabelText("Name")).toHaveFocus()
    expect(writes).toEqual([])
  })

  it("keeps the dialog and what was typed when creating fails", async () => {
    stubHabits([], {
      override: {
        "POST /api/v1/habits": () =>
          apiError(500, "internal_error", "Server error"),
      },
    })
    renderWeek()
    await screen.findByRole("heading", { name: "No habits yet" })

    await userEvent.click(screen.getByRole("button", { name: "New habit" }))
    const dialog = await screen.findByRole("dialog")
    await userEvent.type(within(dialog).getByLabelText("Name"), "Stretch")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create habit" })
    )

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Something went wrong. Try again."
    )
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Stretch")
  })

  describe("description limit (#253)", () => {
    async function createWithDescription(text: string) {
      renderWeek()
      await screen.findByRole("heading", { name: "No habits yet" })
      await userEvent.click(screen.getByRole("button", { name: "New habit" }))
      const dialog = within(await screen.findByRole("dialog"))
      await userEvent.type(dialog.getByLabelText("Name"), "Journal")
      await userEvent.click(dialog.getByLabelText("Description"))
      await userEvent.paste(text)
      await userEvent.click(
        dialog.getByRole("button", { name: "Create habit" })
      )
      return dialog
    }

    it("refuses a description over 5000 characters", async () => {
      const { writes } = stubHabits([])

      const dialog = await createWithDescription("d".repeat(5001))

      const description = dialog.getByLabelText("Description")
      expect(description).toHaveAttribute("aria-invalid", "true")
      expect(description).toHaveAccessibleDescription(
        "Keep the description to 5000 characters."
      )
      expect(description).toHaveFocus()
      expect(writes).toEqual([])
    })

    it("saves a description of exactly 5000 characters", async () => {
      const { bodies } = stubHabits([])

      await createWithDescription("d".repeat(5000))

      await waitFor(() =>
        expect(bodies).toEqual([
          expect.objectContaining({ description: "d".repeat(5000) }),
        ])
      )
    })
  })

  it("deletes a habit once confirmed and moves focus to the heading", async () => {
    const { writes } = stubHabits([read, run])
    renderWeek()
    await card("Read")

    await choose("Read", "Delete")
    const dialog = await screen.findByRole("alertdialog")
    expect(writes).toEqual([])
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete habit" })
    )

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Move Read" })
      ).not.toBeInTheDocument()
    )
    expect(writes).toEqual(["DELETE /api/v1/habits/1"])
    expect(screen.getByText('Deleted "Read"')).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { level: 1, name: "Habits" })
      ).toHaveFocus()
    )

    // The next dialog, cancelled, gives focus back to the menu it came from.
    await choose("Run", "Delete")
    const trigger = screen.getByRole("button", {
      name: "Actions for Run",
      hidden: true,
    })
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Keep habit",
      })
    )
    await waitFor(() => expect(trigger).toHaveFocus())
  })
})

describe("deleting habits that fail or are gone", () => {
  it("keeps the dialog with the reason when deleting fails", async () => {
    stubHabits([read], {
      override: {
        "DELETE /api/v1/habits/1": () =>
          apiError(500, "internal_error", "Server error"),
      },
    })
    renderWeek()
    await card("Read")

    await choose("Read", "Delete")
    const dialog = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete habit" })
    )

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Something went wrong. Try again."
    )
    // Still listed, under the modal dialog.
    expect(
      screen.getByRole("button", { name: "Move Read", hidden: true })
    ).toBeInTheDocument()
  })

  it("counts a habit already deleted elsewhere as deleted", async () => {
    stubHabits([read], {
      override: {
        "DELETE /api/v1/habits/1": () =>
          apiError(404, "habit_not_found", "Habit not found"),
      },
    })
    renderWeek()
    await card("Read")

    await choose("Read", "Delete")
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete habit",
      })
    )

    expect(await screen.findByText('Deleted "Read"')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
  })
})

describe("marking days", () => {
  it("saves two days of a habit at once, each on its own", async () => {
    const answers = new Map<string, (response: Response) => void>()
    const { habits } = stubHabits([read], {
      override: {
        // Answered by the test; a day saved is kept, as the server would.
        "POST /api/v1/habits/1/logs": (request) => {
          const log_date = new URL(request.url).searchParams.get("log_date")!
          return new Promise<Response>((resolve) =>
            answers.set(log_date, (response) => {
              if (response.ok)
                habits[0].logs.push({ id: 9, log_date, count: 1 })
              resolve(response)
            })
          )
        },
      },
    })
    // Last week, which has those days.
    renderWeek("?to=2026-12-04")
    const item = await card("Read")
    const friday = day(item, "Read, Fri, 4 December")
    const saturday = day(item, "Read, Sat, 5 December")

    await userEvent.click(friday)
    await userEvent.click(saturday)
    await waitFor(() => expect(answers.size).toBe(2))
    expect(friday).toHaveAttribute("aria-disabled", "true")
    expect(saturday).toHaveAttribute("aria-disabled", "true")

    answers.get("2026-12-05")!(apiError(500, "internal_error", "Server error"))
    answers.get("2026-12-04")!(
      json(201, { id: 9, log_date: "2026-12-04", count: 1 })
    )

    await waitFor(() => expect(friday).toHaveAttribute("aria-pressed", "true"))
    expect(saturday).toHaveAttribute("aria-pressed", "false")
    expect(saturday).not.toHaveAttribute("aria-disabled", "true")
    expect(await screen.findByRole("alert")).toHaveTextContent(
      'Could not update "Read"'
    )
  })

  it("marks a day and reloads the streaks", async () => {
    const streaks = { 1: { current: 2, longest: 2 } }
    const { writes } = stubHabits([read], { streaks })
    renderWeek()
    const item = await card("Read")
    await waitFor(() => expect(item).toHaveTextContent("Current streak:2 days"))

    streaks[1] = { current: 3, longest: 3 }
    await userEvent.click(day(item, "Read, Wed, 9 December"))

    await waitFor(() => expect(item).toHaveTextContent("Current streak:3 days"))
    expect(day(item, "Read, Wed, 9 December")).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    expect(writes).toEqual(["POST /api/v1/habits/1/logs?log_date=2026-12-09"])
  })

  it("cancels the mark of a past day", async () => {
    const { writes } = stubHabits([read])
    renderWeek()
    const item = await card("Read")
    const monday = day(item, "Read, Mon, 7 December")

    await userEvent.click(monday)

    await waitFor(() => expect(monday).toHaveAttribute("aria-pressed", "false"))
    expect(writes).toEqual(["DELETE /api/v1/habits/1/logs?log_date=2026-12-07"])
  })

  it("sends one request while a day is being saved", async () => {
    let answer!: (response: Response) => void
    const { writes } = stubHabits([read], {
      override: {
        "POST /api/v1/habits/1/logs": () =>
          new Promise<Response>((resolve) => (answer = resolve)),
      },
    })
    renderWeek()
    const item = await card("Read")
    const wednesday = day(item, "Read, Wed, 9 December")

    await userEvent.click(wednesday)
    await waitFor(() =>
      expect(wednesday).toHaveAttribute("aria-disabled", "true")
    )
    await userEvent.click(wednesday)

    expect(writes).toHaveLength(1)
    expect(wednesday).toHaveFocus()
    answer(json(201, { id: 9, log_date: "2026-12-09", count: 1 }))
    await waitFor(() =>
      expect(wednesday).not.toHaveAttribute("aria-disabled", "true")
    )
  })

  // Another tab or the phone got there first: what was asked for holds. The
  // list reload is held back, so the page must show it from the answer.
  it.each([
    {
      write: "POST",
      label: "Read, Wed, 9 December",
      response: () => apiError(409, "conflict", "Already logged for this date"),
      pressed: "true",
    },
    {
      write: "DELETE",
      label: "Read, Mon, 7 December",
      // The code tells it from a deleted habit; the wording is for people.
      response: () => apiError(404, "mark_not_found", "No mark on that day"),
      pressed: "false",
    },
  ])(
    "takes a refused $write as done",
    async ({ write, label, response, pressed }) => {
      let loads = 0
      stubHabits([read], {
        override: {
          [`${write} /api/v1/habits/1/logs`]: response,
          "GET /api/v1/habits": () =>
            loads++ === 0 ? json(200, [read]) : new Promise(() => {}),
        },
      })
      renderWeek()
      const item = await card("Read")

      await userEvent.click(day(item, label))

      await waitFor(() =>
        expect(day(item, label)).toHaveAttribute("aria-pressed", pressed)
      )
      expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    }
  )

  it("says when a mark could not be saved", async () => {
    stubHabits([read], {
      override: {
        "POST /api/v1/habits/1/logs": () =>
          apiError(500, "internal_error", "Server error"),
      },
    })
    renderWeek()
    const item = await card("Read")

    await userEvent.click(day(item, "Read, Wed, 9 December"))

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent('Could not update "Read"')
    expect(alert).toHaveTextContent("Something went wrong. Try again.")
    expect(day(item, "Read, Wed, 9 December")).toHaveAttribute(
      "aria-pressed",
      "false"
    )
    await userEvent.click(
      within(alert).getByRole("button", { name: "Dismiss" })
    )
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("says nothing of a mark lost with a habit the user deleted", async () => {
    let answer!: (response: Response) => void
    stubHabits([read, run], {
      override: {
        "POST /api/v1/habits/1/logs": () =>
          new Promise<Response>((resolve) => (answer = resolve)),
      },
    })
    renderWeek()
    const item = await card("Read")

    await userEvent.click(day(item, "Read, Wed, 9 December"))
    await choose("Read", "Delete")
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete habit",
      })
    )
    await screen.findByText('Deleted "Read"')
    answer(apiError(404, "habit_not_found", "Habit not found"))

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Move Read" })
      ).not.toBeInTheDocument()
    )
    // The 404 has been handled once the reload it starts is done.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("gives the server's reason when a day cannot be marked", async () => {
    // The browser's clock ran ahead of the server's near midnight.
    stubHabits([read], {
      override: {
        "POST /api/v1/habits/1/logs": () =>
          apiError(400, "bad_request", "Cannot log a future date"),
      },
    })
    renderWeek()
    const item = await card("Read")

    await userEvent.click(day(item, "Read, Wed, 9 December"))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Cannot log a future date"
    )
  })

  it("drops a habit deleted elsewhere once cancelling a mark fails", async () => {
    const { habits } = stubHabits([read, run])
    renderWeek()
    const item = await card("Read")

    habits.shift()
    await userEvent.click(day(item, "Read, Mon, 7 December"))

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Move Read" })
      ).not.toBeInTheDocument()
    )
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This habit no longer exists."
    )
  })

  it("drops a habit deleted elsewhere once marking it fails", async () => {
    const { habits } = stubHabits([read, run])
    renderWeek()
    const item = await card("Read")

    habits.shift()
    await userEvent.click(day(item, "Read, Wed, 9 December"))

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Move Read" })
      ).not.toBeInTheDocument()
    )
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This habit no longer exists."
    )
    // Its day had focus: it goes to the page's heading, not to <body>.
    expect(
      screen.getByRole("heading", { level: 1, name: "Habits" })
    ).toHaveFocus()
  })
})
