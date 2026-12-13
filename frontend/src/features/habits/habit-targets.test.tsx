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

/** Eight glasses a day, marked as `counts` says. */
const waterWith = (counts: Record<string, number>) =>
  habit({ id: 1, name: "Water", target: 8, counts })
/** All eight on Monday, three on Tuesday, two today. */
const water = waterWith({ "2026-12-07": 8, "2026-12-08": 3, "2026-12-09": 2 })
const read = habit({ id: 2, name: "Read", days: ["2026-12-08"] })

const counter = () => screen.findByRole("group", { name: "Today: Water" })

describe("a quantity habit on Today (#263)", () => {
  it("shows today's count and adds one at a time, with an Undo", async () => {
    const { writes } = stubHabits([water])
    renderHabits()
    const today = await counter()
    expect(today).toHaveTextContent("2 of 8 today")

    await userEvent.click(
      within(today).getByRole("button", { name: "One more today: Water" })
    )
    await waitFor(() => expect(today).toHaveTextContent("3 of 8 today"))
    expect(writes).toEqual(["POST /api/v1/habits/1/logs?log_date=2026-12-09"])
    expect(screen.getByRole("status")).toHaveTextContent(
      '"Water": 3 of 8 today'
    )

    await userEvent.click(screen.getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(today).toHaveTextContent("2 of 8 today"))
    expect(writes).toEqual([
      "POST /api/v1/habits/1/logs?log_date=2026-12-09",
      "DELETE /api/v1/habits/1/logs?log_date=2026-12-09",
    ])
    expect(
      within(today).getByRole("button", { name: "One more today: Water" })
    ).toHaveFocus()
  })

  it("offers no Undo when the day already had its target", async () => {
    // Marked to 8 elsewhere: the server refuses one more.
    const { habits } = stubHabits([water], {
      override: {
        "POST /api/v1/habits/1/logs": () =>
          apiError(409, "conflict", "Already logged for this date"),
      },
    })
    renderHabits()
    const today = await counter()
    habits[0].logs.find((log) => log.log_date === "2026-12-09")!.count = 8

    await userEvent.click(
      within(today).getByRole("button", { name: "One more today: Water" })
    )

    await waitFor(() => expect(today).toHaveTextContent("8 of 8 today"))
    expect(screen.getByRole("status")).toHaveTextContent(
      'Nothing changed. "Water": 8 of 8 today'
    )
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("says the count the server keeps", async () => {
    // Another device added two since the list loaded: the POST says 5.
    stubHabits([water], {
      override: {
        "POST /api/v1/habits/1/logs": () =>
          json(201, { id: 9, log_date: "2026-12-09", count: 5 }),
      },
    })
    renderHabits()
    const today = await counter()

    await userEvent.click(
      within(today).getByRole("button", { name: "One more today: Water" })
    )

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        '"Water": 5 of 8 today'
      )
    )
  })

  it("takes one back, and none below zero", async () => {
    const { writes } = stubHabits([waterWith({ "2026-12-09": 1 })])
    renderHabits()
    const today = await counter()
    const less = within(today).getByRole("button", {
      name: "One less today: Water",
    })

    await userEvent.click(less)

    await waitFor(() => expect(today).toHaveTextContent("0 of 8 today"))
    expect(writes).toEqual(["DELETE /api/v1/habits/1/logs?log_date=2026-12-09"])
    expect(less).toHaveAttribute("aria-disabled", "true")
  })

  it("is done, and stops adding, once today reaches the target", async () => {
    const { writes } = stubHabits([
      waterWith({ "2026-12-09": 7 }),
      habit({ id: 2, name: "Read" }),
    ])
    renderHabits()
    const today = await counter()
    const more = within(today).getByRole("button", {
      name: "One more today: Water",
    })
    expect(screen.getByText("0 of 2 done today")).toBeVisible()

    await userEvent.click(more)

    await waitFor(() => expect(today).toHaveTextContent("8 of 8 today"))
    expect(screen.getByText("1 of 2 done today")).toBeVisible()
    expect(more).toHaveAttribute("aria-disabled", "true")
    await userEvent.click(more)
    expect(writes).toHaveLength(1)
  })

  it("leaves a habit with target 1 a plain toggle", async () => {
    stubHabits([water, habit({ id: 2, name: "Read" })])
    renderHabits()
    await counter()

    expect(
      screen.getByRole("button", { name: "Done today: Read" })
    ).toHaveAttribute("aria-pressed", "false")
    expect(screen.queryByRole("group", { name: "Today: Read" })).toBeNull()
  })
})

describe("a quantity habit on Week (#263)", () => {
  async function cell(label: string) {
    const table = await screen.findByRole("table", { name: "Habits by day" })
    return within(table).findByRole("button", { name: label })
  }

  it("names each day's count and changes it from the day's menu", async () => {
    const { writes } = stubHabits([water])
    renderHabits("?tab=week")
    const tuesday = await cell("Water, Tue, 8 December, 3 of 8")

    await userEvent.click(tuesday)
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "One more" })
    )
    await cell("Water, Tue, 8 December, 4 of 8")
    await userEvent.click(await cell("Water, Tue, 8 December, 4 of 8"))
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "One less" })
    )

    await cell("Water, Tue, 8 December, 3 of 8")
    expect(writes).toEqual([
      "POST /api/v1/habits/1/logs?log_date=2026-12-08",
      "DELETE /api/v1/habits/1/logs?log_date=2026-12-08",
    ])
  })

  it("offers no more at the target", async () => {
    stubHabits([water])
    renderHabits("?tab=week")

    await userEvent.click(await cell("Water, Mon, 7 December, 8 of 8"))

    expect(
      await screen.findByRole("menuitem", { name: "One more" })
    ).toHaveAttribute("aria-disabled", "true")
    expect(
      screen.getByRole("menuitem", { name: "One less" })
    ).not.toHaveAttribute("aria-disabled")
  })

  it("offers no less at zero", async () => {
    stubHabits([waterWith({})])
    renderHabits("?tab=week")

    await userEvent.click(await cell("Water, Mon, 7 December, 0 of 8"))

    expect(
      await screen.findByRole("menuitem", { name: "One less" })
    ).toHaveAttribute("aria-disabled", "true")
    expect(
      screen.getByRole("menuitem", { name: "One more" })
    ).not.toHaveAttribute("aria-disabled")
  })

  it("counts only the days at the target as done", async () => {
    stubHabits([water, read])
    renderHabits("?tab=week")
    await cell("Water, Mon, 7 December, 8 of 8")

    const totals = screen
      .getByRole("rowheader", { name: "Done" })
      .closest("tr")!
    expect(
      within(totals)
        .getAllByText(/ done$/)
        .map((total) => total.textContent)
    ).toEqual(["1 of 2 done", "1 of 2 done", "0 of 2 done"])
    // Monday only: Tuesday's 3 and today's 2 are short of 8.
    const row = screen
      .getByRole("button", { name: "Move Water" })
      .closest("tr")!
    expect(within(row).getByText("1 of 7 this week")).toBeInTheDocument()
  })
})

describe("the habit dialog's times a day (#263)", () => {
  async function newHabit() {
    await userEvent.click(
      await screen.findByRole("button", { name: "New habit" })
    )
    const dialog = await screen.findByRole("dialog", { name: "New habit" })
    await userEvent.type(within(dialog).getByLabelText("Name"), "Water")
    return dialog
  }

  it("creates a habit marked several times a day", async () => {
    const { bodies } = stubHabits([])
    renderHabits()
    const dialog = await newHabit()

    const times = within(dialog).getByLabelText("Times a day")
    await userEvent.clear(times)
    await userEvent.type(times, "8")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create habit" })
    )

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(bodies).toEqual([expect.objectContaining({ target: 8 })])
  })

  it("asks for a whole number from 1 to 100 and sends nothing else", async () => {
    const { bodies } = stubHabits([])
    renderHabits()
    const dialog = await newHabit()
    const times = within(dialog).getByLabelText("Times a day")

    for (const value of ["0", "101", "2.5"]) {
      await userEvent.clear(times)
      await userEvent.type(times, value)
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Create habit" })
      )
      expect(times).toHaveAccessibleDescription(
        expect.stringContaining("Enter a whole number from 1 to 100.")
      )
      expect(times).toHaveFocus()
    }
    expect(bodies).toEqual([])
  })

  it("fills in the target of a habit being edited", async () => {
    stubHabits([water])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "Actions for Water" })
    )
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }))

    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByLabelText("Times a day")).toHaveValue(8)
  })
})
