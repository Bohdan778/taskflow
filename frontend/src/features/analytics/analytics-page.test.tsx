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
})

/** The card titled so, once the figures are there. */
async function findCard(title: string) {
  const heading = await screen.findByText(title, {
    selector: "[data-slot=card-title]",
  })
  return heading.closest<HTMLElement>("[data-slot=card]")!
}
