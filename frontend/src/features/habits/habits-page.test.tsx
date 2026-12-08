import { screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { habit, renderHabits, stubHabits } from "@/test/habits"
import { apiError } from "@/test/render-app"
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

describe("Habits page", () => {
  it("lists the habits with their current and longest streaks", async () => {
    stubHabits([read, run], {
      streaks: { 1: { current: 2, longest: 9 }, 2: { current: 0, longest: 1 } },
    })
    renderHabits()

    const first = await card("Read")
    expect(first).toHaveTextContent("Ten pages")
    expect(
      await within(first).findByText("Current streak: 2 days")
    ).toBeVisible()
    expect(within(first).getByText("Longest streak: 9 days")).toBeVisible()
    const second = await card("Run")
    expect(
      await within(second).findByText("Longest streak: 1 day")
    ).toBeVisible()
    expect(within(second).getByText("Current streak: 0 days")).toBeVisible()
  })

  it("shows the seven days up to the user's today, marked ones pressed", async () => {
    stubHabits([read])
    renderHabits()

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
    const today = day(item, "Read, Wed, 9 December")
    expect(today).toHaveAttribute("aria-pressed", "false")
    expect(today).toHaveAttribute("aria-current", "date")
  })

  it("steps a week back and returns to today", async () => {
    stubHabits([read])
    const { router } = renderHabits()
    const item = await card("Read")
    const next = screen.getByRole("button", { name: "Next week" })
    expect(next).toHaveAttribute("aria-disabled", "true")

    await userEvent.click(
      screen.getByRole("button", { name: "Previous week" })
    )
    expect(router.state.location.search).toBe("?to=2026-12-02")
    expect(dayNames(item)[0]).toBe("Read, Thu, 26 November")
    expect(next).not.toHaveAttribute("aria-disabled", "true")

    await userEvent.click(next)
    expect(router.state.location.search).toBe("")
    expect(dayNames(item)[6]).toBe("Read, Wed, 9 December")
  })

  it.each(["?to=2026-12-20", "?to=nonsense", "?to=2026-02-30"])(
    "shows the week up to today for %s",
    async (search) => {
      stubHabits([read])
      renderHabits(search)

      const item = await card("Read")
      expect(dayNames(item)[6]).toBe("Read, Wed, 9 December")
    }
  )

  it("says so when there are no habits yet", async () => {
    stubHabits([])
    renderHabits()

    expect(
      await screen.findByRole("heading", { name: "No habits yet" })
    ).toBeVisible()
  })

  it("offers to load a habit's streaks again when they fail", async () => {
    let fail = true
    stubHabits([read], {
      override: {
        "GET /api/v1/habits/1/stats": () =>
          fail
            ? apiError(500, "internal_error", "Server error")
            : new Response(
                JSON.stringify({
                  habit_id: 1,
                  total_logs: 2,
                  current_streak: 2,
                  longest_streak: 2,
                  done_today: false,
                }),
                { headers: { "Content-Type": "application/json" } }
              ),
      },
    })
    renderHabits()

    const item = await card("Read")
    const retry = await within(item).findByRole("button", {
      name: "Retry streaks of Read",
    })
    fail = false
    await userEvent.click(retry)
    expect(
      await within(item).findByText("Current streak: 2 days")
    ).toBeVisible()
  })
})
