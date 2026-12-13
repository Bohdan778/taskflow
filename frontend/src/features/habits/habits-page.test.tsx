import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { habit, renderHabits, stubHabits } from "@/test/habits"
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

async function card(name: string) {
  const heading = await screen.findByRole("heading", { level: 2, name })
  return heading.closest("li")!
}

/** The toggles of a habit's days, oldest first, by their accessible names. */
function dayNames(item: HTMLElement) {
  return within(within(item).getByRole("group"))
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"))
}

function day(item: HTMLElement, label: string) {
  return within(item).getByRole("button", { name: label })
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
    expect(within(first).getByText("Current streak: 2 days")).toBeVisible()
    expect(within(first).getByText("Longest streak: 9 days")).toBeVisible()
    const second = await card("Run")
    expect(within(second).getByText("Longest streak: 1 day")).toBeVisible()
    expect(within(second).getByText("Current streak: 0 days")).toBeVisible()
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
        }),
      ],
      { streaks: { 3: { current: 3, longest: 1 } } }
    )
    renderWeek()

    const item = await card("Swim")
    expect(within(item).getByText("Current streak: 3 weeks")).toBeVisible()
    expect(within(item).getByText("Longest streak: 1 week")).toBeVisible()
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

  it("shows the seven days up to the user's today, marked ones pressed", async () => {
    stubHabits([read])
    renderWeek()

    const item = await card("Read")
    expect(dayNames(item)).toEqual([
      "Read, Thu, 3 December",
      "Read, Fri, 4 December",
      "Read, Sat, 5 December",
      "Read, Sun, 6 December",
      "Read, Mon, 7 December",
      "Read, Tue, 8 December",
      "Read, Wed, 9 December",
    ])
    expect(day(item, "Read, Tue, 8 December")).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    // A marked day keeps its date in sight, as an unmarked one has it.
    expect(day(item, "Read, Tue, 8 December")).toHaveTextContent("Tue8")
    const today = day(item, "Read, Wed, 9 December")
    expect(today).toHaveTextContent("Wed9")
    expect(today).toHaveAttribute("aria-pressed", "false")
    expect(today).toHaveAttribute("aria-current", "date")
  })

  it("steps a week back and returns to today", async () => {
    stubHabits([read])
    const { router } = renderWeek()
    const item = await card("Read")
    const next = screen.getByRole("button", { name: "Next week" })
    expect(next).toHaveAttribute("aria-disabled", "true")

    await userEvent.click(screen.getByRole("button", { name: "Previous week" }))
    expect(router.state.location.search).toBe("?tab=week&to=2026-12-02")
    expect(dayNames(item)[0]).toBe("Read, Thu, 26 November")
    expect(next).not.toHaveAttribute("aria-disabled", "true")

    await userEvent.click(next)
    expect(router.state.location.search).toBe("?tab=week")
    expect(dayNames(item)[6]).toBe("Read, Wed, 9 December")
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
    await within(item).findByText("Current streak: 2 days")
    expect(dayNames(item)[6]).toBe("Read, Wed, 9 December")

    // An unmarked new day: the server's current streak may have ended.
    streaks[1] = { current: 0, longest: 2 }
    expect(
      await within(item).findByRole("button", {
        name: "Read, Thu, 10 December",
      })
    ).toHaveAttribute("aria-current", "date")
    expect(
      await within(item).findByText("Current streak: 0 days")
    ).toBeVisible()
  })

  it("names both years of a week across New Year", async () => {
    stubHabits([read])
    renderWeek("?to=2026-01-03")

    await card("Read")
    expect(screen.getByText("28 Dec 2025 – 3 Jan 2026")).toBeVisible()
  })

  it("names the year of a day from another year", async () => {
    stubHabits([read])
    renderWeek("?to=2026-01-03")

    const item = await card("Read")
    expect(dayNames(item)[3]).toBe("Read, Wed, 31 December 2025")
    expect(dayNames(item)[4]).toBe("Read, Thu, 1 January")
  })

  it.each(["?to=2026-12-20", "?to=nonsense", "?to=2026-02-30"])(
    "shows the week up to today for %s",
    async (search) => {
      stubHabits([read])
      renderWeek(search)

      const item = await card("Read")
      expect(dayNames(item)[6]).toBe("Read, Wed, 9 December")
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

  it("deletes a habit once confirmed and moves focus to the heading", async () => {
    const { writes } = stubHabits([read, run])
    renderWeek()
    await card("Read")

    await userEvent.click(screen.getByRole("button", { name: 'Delete "Read"' }))
    const dialog = await screen.findByRole("alertdialog")
    expect(writes).toEqual([])
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete habit" })
    )

    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Read" })
      ).not.toBeInTheDocument()
    )
    expect(writes).toEqual(["DELETE /api/v1/habits/1"])
    expect(screen.getByText('Deleted "Read"')).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { level: 1, name: "Habits" })
      ).toHaveFocus()
    )

    // The next dialog, cancelled, gives focus back to its own button.
    const trigger = screen.getByRole("button", { name: 'Delete "Run"' })
    await userEvent.click(trigger)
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

    await userEvent.click(screen.getByRole("button", { name: 'Delete "Read"' }))
    const dialog = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete habit" })
    )

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Something went wrong. Try again."
    )
    // Still listed, under the modal dialog.
    expect(
      screen.getByRole("heading", { name: "Read", hidden: true })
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

    await userEvent.click(screen.getByRole("button", { name: 'Delete "Read"' }))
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
              if (response.ok) habits[0].logs.push({ id: 9, log_date })
              resolve(response)
            })
          )
        },
      },
    })
    renderWeek()
    const item = await card("Read")
    const friday = day(item, "Read, Fri, 4 December")
    const saturday = day(item, "Read, Sat, 5 December")

    await userEvent.click(friday)
    await userEvent.click(saturday)
    await waitFor(() => expect(answers.size).toBe(2))
    expect(friday).toHaveAttribute("aria-disabled", "true")
    expect(saturday).toHaveAttribute("aria-disabled", "true")

    answers.get("2026-12-05")!(apiError(500, "internal_error", "Server error"))
    answers.get("2026-12-04")!(json(201, { id: 9, log_date: "2026-12-04" }))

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
    await within(item).findByText("Current streak: 2 days")

    streaks[1] = { current: 3, longest: 3 }
    await userEvent.click(day(item, "Read, Wed, 9 December"))

    expect(
      await within(item).findByText("Current streak: 3 days")
    ).toBeVisible()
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
    answer(json(201, { id: 9, log_date: "2026-12-09" }))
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
    await userEvent.click(screen.getByRole("button", { name: 'Delete "Read"' }))
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete habit",
      })
    )
    await screen.findByText('Deleted "Read"')
    answer(apiError(404, "habit_not_found", "Habit not found"))

    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Read" })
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
        screen.queryByRole("heading", { name: "Read" })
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
        screen.queryByRole("heading", { name: "Read" })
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
