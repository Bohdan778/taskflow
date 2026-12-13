import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { levelOf } from "@/features/habits/history-tab"
import { habit, renderHabits, stubHabits } from "@/test/habits"
import { allowSlowBoardRenders } from "@/test/tasks"

allowSlowBoardRenders()

beforeEach(() => {
  // 00:30 on Wednesday the 9th in Kyiv, still the 8th in UTC.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-08T22:30:00Z") })
})

afterEach(() => {
  vi.useRealTimers()
})

/** Eight glasses a day: all on Monday, three on Tuesday, two today. */
const water = habit({
  id: 1,
  name: "Water",
  target: 8,
  counts: { "2026-12-07": 8, "2026-12-08": 3, "2026-12-09": 2 },
})
/** Read on weekdays, done on Monday 7 and Tuesday 8; one mark in June,
 * before the period. */
const read = habit({
  id: 2,
  name: "Read",
  frequency_type: "weekdays",
  frequency_value: 0b0011111,
  days: ["2026-06-01", "2026-12-07", "2026-12-08"],
  current_streak: 2,
  longest_streak: 9,
})

/** A cell's text as read out: what is hidden from screen readers left out. */
function spoken(cell: HTMLElement): string {
  const copy = cell.cloneNode(true) as HTMLElement
  copy.querySelectorAll("[aria-hidden=true]").forEach((node) => node.remove())
  return copy.textContent ?? ""
}

const card = (name: string) =>
  screen.findByRole("region", { name }).then((region) => within(region))

describe("the History tab (#263)", () => {
  it("is asked for only once it is open", async () => {
    const { requests } = stubHabits([read])
    const { router } = renderHabits()
    await screen.findByText("Read")
    expect(requests()).not.toContain("GET /api/v1/habits/history")

    const view = screen.getByRole("group", { name: "View" })
    await userEvent.click(within(view).getByRole("button", { name: "History" }))

    await card("Read")
    expect(requests()).toContain("GET /api/v1/habits/history")
    expect(router.state.location.search).toBe("?tab=history")
  })

  it("shows each habit's last 30 days kept, its streaks and its period", async () => {
    stubHabits([water, read], { rates: { 2: [16, 20] } })
    renderHabits("?tab=history")

    const reading = await card("Read")
    expect(reading.getByText(/80% of the last 30 days/)).toHaveTextContent(
      "80% of the last 30 days: 16 of 20"
    )
    expect(
      reading.getByText("Current streak:").parentElement
    ).toHaveTextContent("2 days")
    expect(
      reading.getByText("Longest streak:").parentElement
    ).toHaveTextContent("9 days")
    expect(
      (await card("Water")).getByText("Nothing due in the last 30 days yet")
    ).toBeInTheDocument()
    expect(screen.getByText("27 Jul – 9 Dec 2026")).toBeInTheDocument()
  })

  it("draws the period as a map, fuller as a day nears its target", async () => {
    stubHabits([water, read])
    renderHabits("?tab=history")

    const reading = await card("Read")
    expect(
      reading.getByRole("img", {
        name: "Read: done on 2 days from 27 Jul – 9 Dec 2026",
      })
    ).toBeInTheDocument()
    const drinking = await card("Water")
    const map = drinking.getByRole("img", { name: /^Water: done on 1 day/ })
    const level = (title: string) =>
      map.querySelector(`[title="${title}"]`)?.getAttribute("data-level")
    expect(level("Mon 7 Dec: 8 of 8")).toBe("4")
    expect(level("Tue 8 Dec: 3 of 8")).toBe("2")
    expect(level("Wed 9 Dec: 2 of 8")).toBe("1")
    expect(level("Fri 4 Dec: 0 of 8")).toBe("0")
    // The days after today are left blank.
    expect(map.querySelector('[title^="Thu 10 Dec"]')).toBeNull()
  })

  it("shows the same days as a table in words", async () => {
    stubHabits([water, read])
    renderHabits("?tab=history")
    await card("Read")

    const shown = screen.getByRole("group", { name: "Show history as" })
    await userEvent.click(within(shown).getByRole("button", { name: "Table" }))

    const week = (name: string) =>
      within(screen.getByRole("table", { name: `${name}, by week` }))
        .getByRole("rowheader", { name: "7 Dec" })
        .closest("tr")!
    const cells = (name: string) =>
      within(week(name)).getAllByRole("cell").map(spoken)
    expect(cells("Water")).toEqual(["8/8", "3/8", "2/8", "", "", "", ""])
    // Saturday and Sunday are days off; Thursday on are still to come.
    expect(cells("Read")).toEqual(["Done", "Done", "Not done", "", "", "", ""])
    const before = within(screen.getByRole("table", { name: "Read, by week" }))
      .getByRole("rowheader", { name: "30 Nov" })
      .closest("tr")!
    expect(within(before).getAllByRole("cell").map(spoken)).toEqual([
      "Not done",
      "Not done",
      "Not done",
      "Not done",
      "Not done",
      "Off",
      "Off",
    ])
    // The newest week first, the period's first week last.
    const rows = within(screen.getByRole("table", { name: "Read, by week" }))
      .getAllByRole("rowheader")
      .map(spoken)
    expect(rows.at(0)).toBe("7 Dec")
    expect(rows.at(-1)).toBe("27 Jul")
  })

  it("adds one more today to a quantity habit, with an Undo", async () => {
    const { writes } = stubHabits([water])
    renderHabits("?tab=history")
    const drinking = await card("Water")
    expect(drinking.getByText("2 of 8 today")).toBeInTheDocument()

    await userEvent.click(
      drinking.getByRole("button", { name: "One more today: Water" })
    )

    await waitFor(() =>
      expect(drinking.getByText("3 of 8 today")).toBeInTheDocument()
    )
    expect(writes).toEqual(["POST /api/v1/habits/1/logs?log_date=2026-12-09"])
    expect(screen.getByRole("status")).toHaveTextContent(
      '"Water": 3 of 8 today'
    )
    expect(
      drinking
        .getByRole("img", { name: /^Water/ })
        .querySelector('[title="Wed 9 Dec: 3 of 8"]')
    ).not.toBeNull()

    await userEvent.click(screen.getByRole("button", { name: "Undo" }))
    await waitFor(() =>
      expect(drinking.getByText("2 of 8 today")).toBeInTheDocument()
    )
    expect(
      drinking.getByRole("button", { name: "One more today: Water" })
    ).toHaveFocus()
  })

  it("offers no one more for a habit marked once a day, or at its target", async () => {
    const full = habit({
      id: 3,
      name: "Steps",
      target: 2,
      counts: { "2026-12-09": 2 },
    })
    stubHabits([read, full])
    renderHabits("?tab=history")

    expect(
      (await card("Read")).queryByRole("button", { name: /One more/ })
    ).toBeNull()
    expect(
      (await card("Steps")).getByRole("button", {
        name: "One more today: Steps",
      })
    ).toHaveAttribute("aria-disabled", "true")
  })
})

describe("levelOf", () => {
  it("is 0 with no marks, 4 at the target and 1 to 3 on the way", () => {
    expect(levelOf(0, 1)).toBe(0)
    expect(levelOf(1, 1)).toBe(4)
    expect([1, 2, 3, 5, 6, 7].map((count) => levelOf(count, 8))).toEqual([
      1, 1, 2, 2, 3, 3,
    ])
    expect(levelOf(9, 8)).toBe(4)
  })
})
