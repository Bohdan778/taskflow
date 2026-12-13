import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { apiError, json } from "@/test/render-app"
import {
  allowSlowAnalyticsRenders,
  analyticsPeriod,
  renderAnalytics,
  stubAnalytics,
} from "@/test/analytics"

allowSlowAnalyticsRenders()

/** The stat tile with this label. */
function tile(label: string) {
  return screen
    .getByText(label, { selector: "[data-slot=card-description]" })
    .closest<HTMLElement>("[data-slot=card]")!
}

describe("Analytics page", () => {
  it("opens the current month with its task figures", async () => {
    const { asked } = stubAnalytics()
    renderAnalytics()

    expect(
      await screen.findByRole("heading", { level: 1, name: "Analytics" })
    ).toBeInTheDocument()
    expect(await screen.findByText("December 2026")).toBeInTheDocument()
    expect(screen.getByText(/Days in Europe\/Kyiv/)).toBeInTheDocument()
    expect(asked).toEqual(["period=month"])
    expect(within(tile("Created")).getByText("12")).toBeInTheDocument()
    expect(within(tile("Completed")).getByText("8")).toBeInTheDocument()
    expect(within(tile("Completion rate")).getByText("50%")).toBeInTheDocument()
    expect(within(tile("Overdue")).getByText("3")).toBeInTheDocument()
  })

  it("steps through periods in the URL", async () => {
    const user = userEvent.setup()
    const { asked } = stubAnalytics()
    const { router } = renderAnalytics()
    await screen.findByText("December 2026")

    await user.click(screen.getByRole("button", { name: "Previous month" }))
    expect(await screen.findByText("November 2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?period=month&date=2026-11-30")
    expect(asked.at(-1)).toBe("period=month&date=2026-11-30")

    await user.click(screen.getByRole("button", { name: "Next month" }))
    expect(await screen.findByText("December 2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?period=month&date=2026-12-01")

    await user.click(screen.getByRole("button", { name: "Previous month" }))
    await screen.findByText("November 2026")
    await user.click(screen.getByRole("button", { name: "This month" }))
    expect(await screen.findByText("December 2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?period=month")

    await user.click(screen.getByRole("button", { name: "Week" }))
    expect(await screen.findByText("7–13 Dec 2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?period=week")
    expect(asked.at(-1)).toBe("period=week")

    // Back returns to the month.
    await router.navigate(-1)
    expect(await screen.findByText("December 2026")).toBeInTheDocument()
  })

  it("keeps the chosen day when the period kind changes", async () => {
    const user = userEvent.setup()
    stubAnalytics()
    const { router } = renderAnalytics("?period=month&date=2026-03-15")
    await screen.findByText("March 2026")

    await user.click(screen.getByRole("button", { name: "Year" }))
    expect(await screen.findByText("2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?period=year&date=2026-03-15")
  })

  it("asks for the current month when the URL makes no sense", async () => {
    const { asked } = stubAnalytics()
    renderAnalytics("?period=decade&date=2026-13-40")

    expect(await screen.findByText("December 2026")).toBeInTheDocument()
    expect(asked).toEqual(["period=month"])
  })

  it("asks for the current month for a day the API does not take", async () => {
    const { asked } = stubAnalytics()
    renderAnalytics("?period=month&date=0001-05-05")

    expect(await screen.findByText("December 2026")).toBeInTheDocument()
    expect(asked).toEqual(["period=month"])
  })

  it("does not step past the first or last day the API takes", async () => {
    const user = userEvent.setup()
    const { asked } = stubAnalytics()
    const { router } = renderAnalytics("?period=year&date=9998-06-01")
    await screen.findByText("9998")

    const next = screen.getByRole("button", { name: "Next year" })
    expect(next).toHaveAttribute("aria-disabled", "true")
    await user.click(next)
    expect(router.state.location.search).toBe("?period=year&date=9998-06-01")
    expect(
      screen.getByRole("button", { name: "Previous year" })
    ).not.toHaveAttribute("aria-disabled", "true")

    await router.navigate("/analytics?period=month&date=0002-01-15")
    expect(await screen.findByText("January 0002")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Previous month" })
    ).toHaveAttribute("aria-disabled", "true")
    expect(asked.every((query) => !query.includes("date=9999"))).toBe(true)
  })

  it("has no completion rate when no task was created", async () => {
    stubAnalytics((kind, date) =>
      json(
        200,
        analyticsPeriod(kind, date, {
          tasks: {
            created: 0,
            completed: 2,
            completion_rate: null,
            overdue: 0,
          },
        })
      )
    )
    renderAnalytics()

    await screen.findByText("December 2026")
    const rate = tile("Completion rate")
    expect(within(rate).getByText("—")).toBeInTheDocument()
    expect(within(rate).getByText("No tasks created")).toBeInTheDocument()
  })

  it("says so when nothing happened in the period", async () => {
    const user = userEvent.setup()
    stubAnalytics((kind, date) =>
      json(
        200,
        analyticsPeriod(kind, date, {
          tasks: {
            created: 0,
            completed: 0,
            completion_rate: null,
            overdue: 0,
          },
          trend: [],
          projects: [],
          time_allocation: [],
          // A habit with a streak from before, but no mark in the period.
          habits: [
            {
              habit_id: 1,
              name: "Run",
              marks: 0,
              current_streak: 0,
              longest_streak: 4,
              streak_unit: "day",
            },
          ],
        })
      )
    )
    renderAnalytics()

    expect(
      await screen.findByText("No activity in this period")
    ).toBeInTheDocument()
    // The period can still be changed.
    await user.click(screen.getByRole("button", { name: "Previous month" }))
    expect(await screen.findByText("November 2026")).toBeInTheDocument()
  })

  it("shows an error with Try again when the figures cannot load", async () => {
    const user = userEvent.setup()
    let fail = true
    stubAnalytics((kind, date) =>
      fail
        ? apiError(500, "internal_error", "Internal server error")
        : json(200, analyticsPeriod(kind, date))
    )
    renderAnalytics()

    expect(
      await screen.findByRole("heading", { name: "Could not load analytics" })
    ).toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("December 2026")).toBeInTheDocument()
  })

  it("names a period that failed to load and steps on from it", async () => {
    const user = userEvent.setup()
    stubAnalytics((kind, date) =>
      date === "2026-11-15"
        ? apiError(500, "internal_error", "Internal server error")
        : json(200, analyticsPeriod(kind, date))
    )
    const { router } = renderAnalytics("?period=month&date=2026-11-15")

    expect(
      await screen.findByRole("heading", { name: "Could not load analytics" })
    ).toBeInTheDocument()
    expect(screen.getByText("November 2026")).toBeInTheDocument()
    expect(screen.queryByText("Loading period…")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Previous month" }))
    expect(router.state.location.search).toBe("?period=month&date=2026-10-31")
    expect(await screen.findByText("October 2026")).toBeInTheDocument()
  })

  it("keeps the failed period named while Try again runs", async () => {
    const user = userEvent.setup()
    let calls = 0
    let release: () => void = () => {}
    stubAnalytics(async (kind, date) => {
      calls += 1
      if (calls === 1) {
        return apiError(500, "internal_error", "Internal server error")
      }
      await new Promise<void>((resolve) => (release = resolve))
      return json(200, analyticsPeriod(kind, date))
    })
    renderAnalytics("?period=month&date=2026-11-15")

    await user.click(await screen.findByRole("button", { name: "Try again" }))
    // The retry runs: the error and its waiting Try again stay, so does the
    // period it is for.
    await waitFor(() => expect(calls).toBe(2))
    expect(screen.getByText("November 2026")).toBeInTheDocument()
    expect(screen.queryByText("Loading period…")).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Previous month" })
    ).not.toHaveAttribute("aria-disabled", "true")

    release()
    await waitFor(() =>
      expect(within(tile("Created")).getByText("12")).toBeInTheDocument()
    )
  })

  it("keeps a period stepped into named with its error while Try again runs", async () => {
    const user = userEvent.setup()
    let novemberCalls = 0
    let release: () => void = () => {}
    stubAnalytics(async (kind, date) => {
      if (date === "2026-11-30") {
        novemberCalls += 1
        if (novemberCalls === 1) {
          return apiError(500, "internal_error", "Internal server error")
        }
        await new Promise<void>((resolve) => (release = resolve))
      }
      return json(200, analyticsPeriod(kind, date))
    })
    renderAnalytics()
    await screen.findByText("December 2026")

    await user.click(screen.getByRole("button", { name: "Previous month" }))
    await user.click(await screen.findByRole("button", { name: "Try again" }))

    // The retry of November runs: December's figures must not stand in for
    // it, the error and its waiting Try again stay.
    await waitFor(() => expect(novemberCalls).toBe(2))
    expect(screen.getByText("November 2026")).toBeInTheDocument()
    expect(screen.queryByText("December 2026")).not.toBeInTheDocument()
    expect(
      screen.getByRole("heading", { name: "Could not load analytics" })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("region", { name: "Figures" })
    ).not.toBeInTheDocument()

    release()
    expect(
      await screen.findByRole("region", { name: "Figures" })
    ).toHaveAttribute("aria-busy", "false")
    expect(screen.getByText("November 2026")).toBeInTheDocument()
  })

  it("keeps the error of a failed period stepped back into while it reloads", async () => {
    const user = userEvent.setup()
    let novemberCalls = 0
    stubAnalytics(async (kind, date) => {
      if (date === "2026-11-30") {
        novemberCalls += 1
        if (novemberCalls === 1) {
          return apiError(500, "internal_error", "Internal server error")
        }
        await new Promise<void>(() => {})
      }
      return json(200, analyticsPeriod(kind, date))
    })
    renderAnalytics()
    await screen.findByText("December 2026")

    await user.click(screen.getByRole("button", { name: "Previous month" }))
    await screen.findByRole("heading", { name: "Could not load analytics" })
    await user.click(screen.getByRole("button", { name: "Next month" }))
    expect(
      await screen.findByRole("region", { name: "Figures" })
    ).toHaveAttribute("aria-busy", "false")

    // Back into November, whose error is cached: it reloads on its own, with
    // no Try again, and December's figures must not stand in for it.
    await user.click(screen.getByRole("button", { name: "Previous month" }))
    await waitFor(() => expect(novemberCalls).toBe(2))
    expect(screen.getByText("November 2026")).toBeInTheDocument()
    expect(screen.queryByText("December 2026")).not.toBeInTheDocument()
    expect(
      screen.getByRole("heading", { name: "Could not load analytics" })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("region", { name: "Figures" })
    ).not.toBeInTheDocument()
  })

  it("says nothing about loading next to an error for the current period", async () => {
    stubAnalytics(() =>
      apiError(500, "internal_error", "Internal server error")
    )
    renderAnalytics()

    expect(
      await screen.findByRole("heading", { name: "Could not load analytics" })
    ).toBeInTheDocument()
    expect(screen.queryByText("Loading period…")).not.toBeInTheDocument()
  })

  it("keeps the figures when a refresh fails", async () => {
    let fail = false
    stubAnalytics((kind, date) =>
      fail
        ? apiError(500, "internal_error", "Internal server error")
        : json(200, analyticsPeriod(kind, date))
    )
    const { queryClient } = renderAnalytics()
    await screen.findByText("December 2026")

    fail = true
    await queryClient.refetchQueries()

    expect(
      await screen.findByText("Could not refresh analytics")
    ).toBeInTheDocument()
    expect(within(tile("Created")).getByText("12")).toBeInTheDocument()
  })

  it("keeps the last figures, marked busy, while the next period loads", async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    stubAnalytics(async (kind, date) => {
      if (date !== "2026-12-07") {
        await new Promise<void>((resolve) => (release = resolve))
      }
      return json(200, analyticsPeriod(kind, date))
    })
    renderAnalytics()
    await screen.findByText("December 2026")

    await user.click(screen.getByRole("button", { name: "Previous month" }))

    const figures = screen.getByRole("region", { name: "Figures" })
    await waitFor(() => expect(figures).toHaveAttribute("aria-busy", "true"))
    expect(within(tile("Created")).getByText("12")).toBeInTheDocument()

    release()
    expect(await screen.findByText("November 2026")).toBeInTheDocument()
    await waitFor(() => expect(figures).toHaveAttribute("aria-busy", "false"))
  })

  it("steps from the period being loaded, not from the one still shown", async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    stubAnalytics(async (kind, date) => {
      if (date !== "2026-12-07") {
        await new Promise<void>((resolve) => (release = resolve))
      }
      return json(200, analyticsPeriod(kind, date))
    })
    const { router } = renderAnalytics()
    await screen.findByText("December 2026")

    const next = screen.getByRole("button", { name: "Next month" })
    await user.click(next)
    expect(router.state.location.search).toBe("?period=month&date=2027-01-01")
    // December is still on screen: a step from it would land on January again.
    await user.click(next)
    expect(router.state.location.search).toBe("?period=month&date=2027-01-01")
    expect(next).toHaveFocus()

    release()
    expect(await screen.findByText("January 2027")).toBeInTheDocument()
    await user.click(next)
    expect(router.state.location.search).toBe("?period=month&date=2027-02-01")

    // One step each way in the history: no duplicate January to step through.
    await router.navigate(-1)
    await router.navigate(-1)
    expect(router.state.location.search).toBe("")
  })

  describe("completion trend", () => {
    it("names both series in its legend", async () => {
      stubAnalytics()
      renderAnalytics()

      const card = await findCard("Completion trend")
      expect(within(card).getByText("Completed")).toBeInTheDocument()
      expect(within(card).getByText("Created")).toBeInTheDocument()
    })

    it("shows each day as a table row", async () => {
      const user = userEvent.setup()
      stubAnalytics()
      renderAnalytics()

      const card = await findCard("Completion trend")
      await user.click(within(card).getByRole("button", { name: "Table" }))

      const table = within(card).getByRole("table")
      const rows = within(table).getAllByRole("row").slice(1)
      expect(rows).toHaveLength(31)
      // The fixture's third day (index 2): created 2 % 3, completed 2 % 2.
      expect(
        within(rows[2])
          .getAllByRole("cell")
          .map((cell) => cell.textContent)
      ).toEqual(["3 Dec", "2", "0"])
    })

    it("names a year's buckets by the week they start", async () => {
      const user = userEvent.setup()
      stubAnalytics()
      renderAnalytics("?period=year&date=2026-03-15")

      const card = await findCard("Completion trend")
      await user.click(within(card).getByRole("button", { name: "Table" }))

      const rows = within(within(card).getByRole("table")).getAllByRole("row")
      // 1 Jan 2026 is a Thursday: the first bucket is cut by the year's start.
      expect(within(rows[1]).getAllByRole("cell")[0]).toHaveTextContent(
        "Week of 1 Jan"
      )
      expect(within(rows[2]).getAllByRole("cell")[0]).toHaveTextContent(
        "Week of 5 Jan"
      )
    })
  })

  describe("projects", () => {
    it("lists each project's completed of created, in the server's order", async () => {
      stubAnalytics()
      renderAnalytics()

      const items = within(await findCard("Projects")).getAllByRole("listitem")
      expect(items).toHaveLength(2)
      expect(items[0]).toHaveTextContent("Website")
      expect(items[0]).toHaveTextContent("3 of 5 completed")
      // Tasks with no project come last, under a name of their own.
      expect(items[1]).toHaveTextContent("No project")
      expect(items[1]).toHaveTextContent("5 of 7 completed")
    })

    it("counts only completed tasks when none was created in the period", async () => {
      stubAnalytics((kind, date) =>
        json(
          200,
          analyticsPeriod(kind, date, {
            projects: [
              { project_id: 2, name: "Docs", created: 0, completed: 3 },
            ],
          })
        )
      )
      renderAnalytics()

      const [item] = within(await findCard("Projects")).getAllByRole("listitem")
      expect(item).toHaveTextContent("3 completed")
      expect(item).not.toHaveTextContent(" of ")
    })

    it("never says more completed of fewer created", async () => {
      // Completed counts tasks created before the period too.
      stubAnalytics((kind, date) =>
        json(
          200,
          analyticsPeriod(kind, date, {
            projects: [
              { project_id: 2, name: "Docs", created: 2, completed: 4 },
            ],
          })
        )
      )
      renderAnalytics()

      const [item] = within(await findCard("Projects")).getAllByRole("listitem")
      expect(item).toHaveTextContent("4 completed · 2 created")
      expect(item).not.toHaveTextContent(" of ")
    })

    it("has a table with the same figures", async () => {
      const user = userEvent.setup()
      stubAnalytics()
      renderAnalytics()

      const card = await findCard("Projects")
      await user.click(within(card).getByRole("button", { name: "Table" }))

      const rows = within(within(card).getByRole("table")).getAllByRole("row")
      expect(
        rows.map((row) =>
          within(row)
            .queryAllByRole("cell")
            .map((cell) => cell.textContent)
        )
      ).toEqual([[], ["Website", "5", "3"], ["No project", "7", "5"]])
    })
  })

  describe("time allocation", () => {
    it("draws each bar as its share of the largest, on one common track", async () => {
      stubAnalytics()
      renderAnalytics()

      const card = await findCard("Time allocation")
      // jsdom does no layout: check the width each bar asks of its track.
      // A flex-basis next to the value label shrinks only the longest bar.
      const bars = within(card)
        .getAllByRole("listitem")
        .map((item) => item.querySelector<HTMLElement>("[data-slot=bar]")!)
      expect(bars.map((bar) => bar.style.width)).toEqual(["100%", "30%"])
    })

    it("ranks scheduled time by project", async () => {
      stubAnalytics()
      renderAnalytics()

      const card = await findCard("Time allocation")
      expect(
        within(card).getByText("Scheduled event time by task project")
      ).toBeInTheDocument()
      const items = within(card).getAllByRole("listitem")
      expect(items[0]).toHaveTextContent("Website")
      expect(items[0]).toHaveTextContent("2 h 30 min")
      expect(items[1]).toHaveTextContent("No project")
      expect(items[1]).toHaveTextContent("45 min")
    })

    it("has a table with the same figures", async () => {
      const user = userEvent.setup()
      stubAnalytics()
      renderAnalytics()

      const card = await findCard("Time allocation")
      await user.click(within(card).getByRole("button", { name: "Table" }))

      const rows = within(within(card).getByRole("table")).getAllByRole("row")
      expect(
        rows.slice(1).map((row) =>
          within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent)
        )
      ).toEqual([
        ["Website", "2 h 30 min"],
        ["No project", "45 min"],
      ])
    })
  })

  describe("habits", () => {
    it("lists each habit's marks in the period and its streaks", async () => {
      stubAnalytics()
      renderAnalytics()

      const card = await findCard("Habits")
      // The list is named by the card, for moving between lists.
      const list = within(card).getByRole("list", { name: "Habits" })
      const items = within(list).getAllByRole("listitem")
      expect(items).toHaveLength(2)
      expect(items[0]).toHaveTextContent("Run")
      expect(items[0]).toHaveTextContent("12 marks")
      expect(items[0]).toHaveTextContent("Current streak 3 days")
      expect(items[0]).toHaveTextContent("Longest 9 days")
      expect(items[1]).toHaveTextContent("Read")
      expect(items[1]).toHaveTextContent("1 mark")
      expect(items[1]).not.toHaveTextContent("1 marks")
      expect(items[1]).toHaveTextContent("Current streak 0 days")
      expect(items[1]).toHaveTextContent("Longest 1 day")
    })

    it("counts habit marks as activity in the period", async () => {
      stubAnalytics((kind, date) =>
        json(
          200,
          analyticsPeriod(kind, date, {
            tasks: {
              created: 0,
              completed: 0,
              completion_rate: null,
              overdue: 0,
            },
            trend: [],
            projects: [],
            time_allocation: [],
            habits: [
              {
                habit_id: 1,
                name: "Run",
                marks: 2,
                current_streak: 2,
                longest_streak: 2,
                streak_unit: "day",
              },
            ],
          })
        )
      )
      renderAnalytics()

      const [item] = within(await findCard("Habits")).getAllByRole("listitem")
      expect(item).toHaveTextContent("2 marks")
      expect(
        screen.queryByText("No activity in this period")
      ).not.toBeInTheDocument()
    })
  })

  it("says so in a card whose list is empty", async () => {
    stubAnalytics((kind, date) =>
      json(
        200,
        analyticsPeriod(kind, date, {
          projects: [],
          time_allocation: [],
          habits: [],
        })
      )
    )
    renderAnalytics()

    expect(
      within(await findCard("Projects")).getByText(
        "No tasks created or completed"
      )
    ).toBeInTheDocument()
    expect(
      within(await findCard("Time allocation")).getByText("No scheduled events")
    ).toBeInTheDocument()
    expect(
      within(await findCard("Habits")).getByText("No habits yet")
    ).toBeInTheDocument()
  })
})

/** The card titled so, once the figures are there. */
async function findCard(title: string) {
  const heading = await screen.findByText(title, {
    selector: "[data-slot=card-title]",
  })
  return heading.closest<HTMLElement>("[data-slot=card]")!
}
