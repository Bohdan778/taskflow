import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  allowSlowCalendarRenders,
  calendarEvent,
  renderCalendar,
  stubCalendar,
} from "@/test/calendar"
import { json } from "@/test/render-app"

allowSlowCalendarRenders()

/** Waits for the page heading to read `name` (it says "Calendar" while loading). */
function heading(name: string) {
  return screen.findByRole("heading", { level: 1, name })
}

afterEach(() => {
  vi.useRealTimers()
})

describe("CalendarPage", () => {
  it("loads the visible week in the user's timezone and places events by local day", async () => {
    const { listed } = stubCalendar([calendarEvent()])
    renderCalendar()

    expect(await heading("7 – 13 Dec 2026")).toBeInTheDocument()
    const tuesday = await screen.findByRole("group", { name: "Tue 8 Dec" })
    expect(
      await within(tuesday).findByRole("button", {
        name: "Standup, 00:30 – 01:30",
      })
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole("group", { name: "Mon 7 Dec" })).queryByRole(
        "button",
        { name: /Standup/ }
      )
    ).toBeNull()
    expect(listed[0].searchParams.get("start")).toBe("2026-12-06T22:00:00.000Z")
    expect(listed[0].searchParams.get("end")).toBe("2026-12-13T22:00:00.000Z")
    expect(screen.getByText(/Times in Europe\/Kyiv/)).toBeInTheDocument()
  })

  it("draws an event that crosses midnight in both days", async () => {
    // 23:00-01:00 in Kyiv.
    stubCalendar([
      calendarEvent({
        start_time: "2026-12-07T21:00:00Z",
        end_time: "2026-12-07T23:00:00Z",
      }),
    ])
    renderCalendar()

    for (const day of ["Mon 7 Dec", "Tue 8 Dec"]) {
      const column = await screen.findByRole("group", { name: day })
      expect(
        await within(column).findByRole("button", {
          name: "Standup, 23:00 – 01:00",
        })
      ).toBeInTheDocument()
    }
  })

  it("moves between periods and keeps the view in the URL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-20T10:00:00Z"))
    stubCalendar()
    const { router } = renderCalendar()
    const user = userEvent.setup()
    await heading("7 – 13 Dec 2026")

    await user.click(screen.getByRole("button", { name: "Next week" }))
    expect(await heading("14 – 20 Dec 2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?view=week&date=2026-12-14")

    await user.click(screen.getByRole("button", { name: "Previous week" }))
    await user.click(screen.getByRole("button", { name: "Previous week" }))
    expect(await heading("30 Nov – 6 Dec 2026")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Today" }))
    expect(await heading("14 – 20 Dec 2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?view=week&date=2026-12-20")
  })

  it("switches to the month and day views", async () => {
    stubCalendar([calendarEvent()])
    const { router } = renderCalendar()
    const user = userEvent.setup()
    await heading("7 – 13 Dec 2026")

    await user.click(screen.getByRole("button", { name: "Month" }))
    expect(await heading("December 2026")).toBeInTheDocument()
    expect(
      screen.getAllByRole("button", { name: /^New event on / })
    ).toHaveLength(35)
    expect(
      await screen.findByRole("button", { name: "Standup, 00:30 – 01:30" })
    ).toBeInTheDocument()
    expect(router.state.location.search).toBe("?view=month&date=2026-12-07")

    await user.click(screen.getByRole("button", { name: "Day" }))
    expect(await heading("Mon, 7 Dec 2026")).toBeInTheDocument()
    expect(
      screen.getAllByRole("group", { name: /^\w{3} \d{1,2} \w{3}$/ })
    ).toHaveLength(1)
  })

  it("shows at most three events in a month cell and opens the day for the rest", async () => {
    const hour = (i: number) => String(i + 7).padStart(2, "0")
    const events = [0, 1, 2, 3, 4].map((i) =>
      calendarEvent({
        id: i + 1,
        title: `Call ${i + 1}`,
        start_time: `2026-12-08T${hour(i)}:00:00Z`,
        end_time: `2026-12-08T${hour(i)}:30:00Z`,
      })
    )
    stubCalendar(events)
    const { router } = renderCalendar("?view=month&date=2026-12-08")
    const user = userEvent.setup()

    await screen.findByRole("button", { name: /^Call 3,/ })
    expect(screen.queryByRole("button", { name: /^Call 4,/ })).toBeNull()

    await user.click(
      screen.getByRole("button", { name: "2 more on Tue 8 Dec" })
    )
    expect(router.state.location.search).toBe("?view=day&date=2026-12-08")
    expect(
      await screen.findByRole("button", { name: /^Call 5,/ })
    ).toBeInTheDocument()
  })

  it("falls back to this week for a bad date or view in the URL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"))
    stubCalendar()
    renderCalendar("?view=year&date=yesterday")

    expect(await heading("7 – 13 Dec 2026")).toBeInTheDocument()
  })

  it("shows the loading state, not an empty grid, while the next period loads", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    stubCalendar([], {
      "GET /api/v1/schedule": async (request) => {
        // The next week (from 13 Dec 22:00Z) answers only when released.
        const start = new URL(request.url).searchParams.get("start")
        if (start === "2026-12-13T22:00:00.000Z") await gate
        return json(200, [])
      },
    })
    renderCalendar()
    const user = userEvent.setup()
    await screen.findByRole("group", { name: "Mon 7 Dec" })

    await user.click(screen.getByRole("button", { name: "Next week" }))

    expect(
      await screen.findByRole("status", { name: "Loading events" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("group", { name: "Mon 7 Dec" })).toBeNull()
    expect(screen.queryByRole("group", { name: "Mon 14 Dec" })).toBeNull()
    release()
    expect(
      await screen.findByRole("group", { name: "Mon 14 Dec" })
    ).toBeInTheDocument()
  })

  it("shows a loading state, then the error with a retry", async () => {
    let fail = true
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    stubCalendar([], {
      "GET /api/v1/schedule": async () => {
        await gate
        return fail
          ? json(500, { error: { code: "x", message: "boom", details: null } })
          : json(200, [calendarEvent()])
      },
    })
    renderCalendar()
    const user = userEvent.setup()

    expect(
      await screen.findByRole("status", { name: "Loading events" })
    ).toBeInTheDocument()
    release()
    expect(
      await screen.findByText("Could not load events.")
    ).toBeInTheDocument()

    fail = false
    await user.click(screen.getByRole("button", { name: "Retry" }))
    expect(
      await screen.findByRole("button", { name: "Standup, 00:30 – 01:30" })
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByText("Could not load events.")).toBeNull()
    )
  })

  it("shows an error when the settings cannot be loaded", async () => {
    stubCalendar([], {
      "GET /api/v1/users/me/settings": () =>
        json(500, { error: { code: "x", message: "boom", details: null } }),
    })
    renderCalendar()

    expect(
      await screen.findByText("Could not load your settings.")
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument()
  })
})
