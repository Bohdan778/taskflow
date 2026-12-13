import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { UNDO_MS } from "@/features/habits/undo-toast"
import { habit, renderHabits, stubHabits } from "@/test/habits"
import { apiError, json } from "@/test/render-app"
import { allowSlowBoardRenders } from "@/test/tasks"

allowSlowBoardRenders()

beforeEach(() => {
  // 00:30 on Wednesday the 9th in Kyiv (the user's timezone), still the 8th
  // in UTC: the tab's today is the user's.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-08T22:30:00Z") })
})

afterEach(() => {
  vi.useRealTimers()
})

const read = habit({
  id: 1,
  name: "Read",
  time_of_day: "morning",
  days: ["2026-12-09"],
})
const run = habit({ id: 2, name: "Run", time_of_day: "evening" })
const stretch = habit({ id: 3, name: "Stretch" })
// Saturdays only: not due on a Wednesday.
const swim = habit({
  id: 4,
  name: "Swim",
  frequency_type: "weekdays",
  frequency_value: 0b0100000,
})

function section(name: string) {
  return screen.getByRole("region", { name })
}

const names = (region: HTMLElement) =>
  within(region)
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent)

describe("Habits page, Today tab", () => {
  it("groups today's habits by time of day, with the day's progress", async () => {
    stubHabits([read, run, stretch, swim])
    renderHabits()

    await screen.findByRole("heading", { level: 3, name: "Read" })
    expect(screen.getByText("1 of 3 done today")).toBeVisible()
    expect(names(section("Morning"))).toEqual(["Read"])
    expect(names(section("Evening"))).toEqual(["Run"])
    expect(names(section("Anytime"))).toEqual(["Stretch"])
    expect(names(section("Not today"))).toEqual(["Swim"])
    expect(
      screen.getByRole("button", { name: "Done today: Read" })
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      screen.getByRole("button", { name: "Done today: Run" })
    ).toHaveAttribute("aria-pressed", "false")
  })

  it("says how often, the week so far and the streak of each habit", async () => {
    stubHabits(
      [
        habit({
          id: 5,
          name: "Gym",
          frequency_type: "weekly_count",
          frequency_value: 3,
          streak_unit: "week",
          days: ["2026-12-06", "2026-12-07"],
        }),
      ],
      { streaks: { 5: { current: 2, longest: 4 } } }
    )
    renderHabits()

    const row = (await screen.findByRole("heading", { level: 3, name: "Gym" }))
      .parentElement!
    // Sunday the 6th is last week.
    expect(row).toHaveTextContent("3 times a week")
    expect(row).toHaveTextContent("1 of 3 this week")
    expect(row).toHaveTextContent("Current streak:2 weeks")
  })

  it("marks a habit done today and takes it back with Undo", async () => {
    const { writes } = stubHabits([run])
    renderHabits()
    const done = await screen.findByRole("button", { name: "Done today: Run" })

    await userEvent.click(done)
    await waitFor(() => expect(done).toHaveAttribute("aria-pressed", "true"))
    expect(writes).toEqual(["POST /api/v1/habits/2/logs?log_date=2026-12-09"])
    expect(screen.getByRole("status")).toHaveTextContent('"Run" done')

    await userEvent.click(screen.getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(done).toHaveAttribute("aria-pressed", "false"))
    expect(writes).toEqual([
      "POST /api/v1/habits/2/logs?log_date=2026-12-09",
      "DELETE /api/v1/habits/2/logs?log_date=2026-12-09",
    ])
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("offers Undo only once the mark is saved", async () => {
    let save = () => {}
    const saved = new Promise<void>((resolve) => (save = resolve))
    const { writes } = stubHabits([run], {
      override: {
        "POST /api/v1/habits/2/logs": async () => {
          await saved
          return json(201, { id: 9, log_date: "2026-12-09", count: 1 })
        },
      },
    })
    renderHabits()

    await userEvent.click(
      await screen.findByRole("button", { name: "Done today: Run" })
    )
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()

    save()
    await userEvent.click(await screen.findByRole("button", { name: "Undo" }))
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes[1]).toBe("DELETE /api/v1/habits/2/logs?log_date=2026-12-09")
  })

  it("puts focus back on the habit's mark after Undo", async () => {
    stubHabits([run])
    renderHabits()
    const done = await screen.findByRole("button", { name: "Done today: Run" })
    await userEvent.click(done)

    screen.getByRole("button", { name: "Undo" }).focus()
    await userEvent.keyboard("{Enter}")

    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
    expect(done).toHaveFocus()
  })

  it("takes the Undo away after a few seconds", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      now: new Date("2026-12-08T22:30:00Z"),
      shouldAdvanceTime: true,
    })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    stubHabits([run])
    renderHabits()

    await user.click(
      await screen.findByRole("button", { name: "Done today: Run" })
    )
    await screen.findByRole("button", { name: "Undo" })
    // The pointer is still on the mark, not on the Undo.
    act(() => vi.advanceTimersByTime(UNDO_MS))

    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("keeps the Undo while the pointer or focus is on it", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      now: new Date("2026-12-08T22:30:00Z"),
      shouldAdvanceTime: true,
    })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    stubHabits([run])
    renderHabits()
    const done = await screen.findByRole("button", { name: "Done today: Run" })
    await user.click(done)
    const undo = await screen.findByRole("button", { name: "Undo" })

    await user.hover(undo)
    act(() => vi.advanceTimersByTime(UNDO_MS * 2))
    expect(undo).toBeVisible()

    await user.unhover(undo)
    act(() => undo.focus())
    act(() => vi.advanceTimersByTime(UNDO_MS * 2))
    expect(undo).toBeVisible()

    act(() => done.focus())
    act(() => vi.advanceTimersByTime(UNDO_MS))
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("takes the next Undo away too after one was pressed", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      now: new Date("2026-12-08T22:30:00Z"),
      shouldAdvanceTime: true,
    })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    stubHabits([run])
    renderHabits()
    const done = await screen.findByRole("button", { name: "Done today: Run" })

    await user.click(done)
    await user.click(await screen.findByRole("button", { name: "Undo" }))
    await waitFor(() => expect(done).toHaveAttribute("aria-pressed", "false"))
    await user.click(done)
    await screen.findByRole("button", { name: "Undo" })
    act(() => vi.advanceTimersByTime(UNDO_MS))

    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("says when a mark could not be saved", async () => {
    stubHabits([run], {
      override: {
        "POST /api/v1/habits/2/logs": () =>
          apiError(500, "server_error", "Internal error"),
      },
    })
    renderHabits()

    await userEvent.click(
      await screen.findByRole("button", { name: "Done today: Run" })
    )

    expect(await screen.findByText('Could not update "Run"')).toBeVisible()
    expect(screen.getByRole("status")).not.toHaveTextContent("done")
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("takes the Undo away when its habit is deleted", async () => {
    stubHabits([run])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "Done today: Run" })
    )
    await screen.findByRole("button", { name: "Undo" })

    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Run" })
    )
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Delete" })
    )
    const confirm = await screen.findByRole("alertdialog")
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete habit" })
    )

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent('Deleted "Run"')
    )
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })

  it("says where archived habits are when none is active", async () => {
    stubHabits([habit({ id: 1, archived_at: "2026-12-01T10:00:00Z" })])
    renderHabits()

    expect(
      await screen.findByRole("heading", { name: "No habits yet" })
    ).toBeVisible()
    expect(
      screen.getByText(/Archived habits are on the Week tab\./)
    ).toBeVisible()
  })

  it("switches to the week and back", async () => {
    stubHabits([read])
    const { router } = renderHabits()
    await screen.findByRole("heading", { level: 3, name: "Read" })

    const view = screen.getByRole("group", { name: "View" })
    await userEvent.click(within(view).getByRole("button", { name: "Week" }))
    expect(router.state.location.search).toBe("?tab=week")
    expect(
      await screen.findByRole("table", { name: "Habits by day" })
    ).toBeVisible()
    expect(screen.getByRole("button", { name: "Move Read" })).toBeVisible()

    await userEvent.click(within(view).getByRole("button", { name: "Today" }))
    expect(router.state.location.search).toBe("")
  })
})

describe("habit dialog", () => {
  it("creates a habit done a few times a week, with its time, colour and icon", async () => {
    const { bodies } = stubHabits([])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "New habit" })
    )
    const dialog = await screen.findByRole("dialog", { name: "New habit" })

    await userEvent.type(within(dialog).getByLabelText("Name"), "Swim")
    await userEvent.selectOptions(
      within(dialog).getByLabelText("How often"),
      "Times a week"
    )
    await userEvent.selectOptions(
      within(dialog).getByLabelText("Times a week"),
      "2"
    )
    await userEvent.selectOptions(
      within(dialog).getByLabelText("Time of day"),
      "Morning"
    )
    await userEvent.click(within(dialog).getByRole("radio", { name: "Blue" }))
    await userEvent.click(within(dialog).getByRole("radio", { name: "Water" }))
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create habit" })
    )

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(bodies).toEqual([
      {
        name: "Swim",
        frequency_type: "weekly_count",
        frequency_value: 2,
        time_of_day: "morning",
        target: 1,
        color: "blue",
        icon: "droplet",
      },
    ])
  })

  it("creates a habit on set days, Monday to Friday by default", async () => {
    const { bodies } = stubHabits([])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "New habit" })
    )
    const dialog = await screen.findByRole("dialog", { name: "New habit" })

    await userEvent.type(within(dialog).getByLabelText("Name"), "Walk")
    await userEvent.selectOptions(
      within(dialog).getByLabelText("How often"),
      "On set days"
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Friday" })
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Saturday" })
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create habit" })
    )

    await waitFor(() => expect(bodies).toHaveLength(1))
    // Monday to Thursday and Saturday.
    expect(bodies[0]).toMatchObject({
      frequency_type: "weekdays",
      frequency_value: 0b0101111,
    })
  })

  it("asks for at least one day and sends nothing without one", async () => {
    const { bodies } = stubHabits([])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "New habit" })
    )
    const dialog = await screen.findByRole("dialog", { name: "New habit" })

    await userEvent.type(within(dialog).getByLabelText("Name"), "Walk")
    await userEvent.selectOptions(
      within(dialog).getByLabelText("How often"),
      "On set days"
    )
    for (const day of [
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
    ]) {
      await userEvent.click(within(dialog).getByRole("button", { name: day }))
    }
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create habit" })
    )

    expect(within(dialog).getByText("Pick at least one day.")).toBeVisible()
    expect(bodies).toEqual([])
  })

  it("edits a habit from its menu", async () => {
    const { bodies, writes } = stubHabits([read])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "Actions for Read" })
    )
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }))
    const dialog = await screen.findByRole("dialog", { name: "Edit habit" })

    const name = within(dialog).getByLabelText("Name")
    expect(name).toHaveValue("Read")
    expect(within(dialog).getByLabelText("Time of day")).toHaveValue("morning")
    await userEvent.clear(name)
    await userEvent.type(name, "Read more")
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save habit" })
    )

    expect(
      await screen.findByRole("heading", { level: 3, name: "Read more" })
    ).toBeVisible()
    expect(writes).toEqual(["PATCH /api/v1/habits/1"])
    expect(bodies).toEqual([
      {
        name: "Read more",
        frequency_type: "daily",
        frequency_value: null,
        time_of_day: "morning",
        target: 1,
        color: null,
        icon: null,
        description: null,
      },
    ])
  })

  it("fills in the days of a habit on set days and saves new ones", async () => {
    const { bodies } = stubHabits([
      habit({
        id: 6,
        name: "Yoga",
        frequency_type: "weekdays",
        frequency_value: 0b0010101,
      }),
    ])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "Actions for Yoga" })
    )
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }))
    const dialog = await screen.findByRole("dialog", { name: "Edit habit" })

    expect(within(dialog).getByLabelText("How often")).toHaveValue("weekdays")
    const pressed = within(dialog)
      .getAllByRole("button", { pressed: true })
      .map((day) => day.getAttribute("aria-label"))
    expect(pressed).toEqual(["Monday", "Wednesday", "Friday"])

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Friday" })
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Sunday" })
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save habit" })
    )

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({
      frequency_type: "weekdays",
      frequency_value: 0b1000101,
    })
  })

  it("fills in the count of a weekly habit and can make it daily", async () => {
    const { bodies } = stubHabits([
      habit({
        id: 7,
        name: "Gym",
        frequency_type: "weekly_count",
        frequency_value: 3,
        streak_unit: "week",
      }),
    ])
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "Actions for Gym" })
    )
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }))
    const dialog = await screen.findByRole("dialog", { name: "Edit habit" })

    expect(within(dialog).getByLabelText("Times a week")).toHaveValue("3")
    await userEvent.selectOptions(
      within(dialog).getByLabelText("How often"),
      "Every day"
    )
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save habit" })
    )

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({
      frequency_type: "daily",
      frequency_value: null,
    })
  })

  it("keeps the edit and what was typed when saving fails", async () => {
    stubHabits([read], {
      override: {
        "PATCH /api/v1/habits/1": () =>
          apiError(500, "server_error", "Internal error"),
      },
    })
    renderHabits()
    await userEvent.click(
      await screen.findByRole("button", { name: "Actions for Read" })
    )
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }))
    const dialog = await screen.findByRole("dialog", { name: "Edit habit" })
    await userEvent.type(within(dialog).getByLabelText("Name"), "!")

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save habit" })
    )

    expect(await within(dialog).findByRole("alert")).toBeVisible()
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Read!")
  })
})
