import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  allowSlowCalendarRenders,
  calendarEvent,
  kyivSettings,
  renderCalendar,
  stubCalendar,
  warmUpCalendar,
} from "@/test/calendar"
import { scheduleKey, settingsKey } from "@/features/calendar/api"
import { apiError, json } from "@/test/render-app"

allowSlowCalendarRenders()
warmUpCalendar()

/** Waits for the page heading to read `name` (it says "Calendar" while loading). */
function heading(name: string) {
  return screen.findByRole("heading", { level: 1, name })
}

/** The loading state of the events (the page has other status regions). */
async function loadingEvents() {
  const label = await screen.findByText("Loading events")
  return label.closest('[role="status"]')
}

/**
 * Lets the page re-render: TanStack Query tells observers on a timer
 * (notifyManager's default scheduler, setTimeout 0). Checks that something
 * did NOT happen need it, or they run before the render and pass on code
 * with the bug; the #93 test did exactly that without it. If the scheduler
 * changes, this must wait for the new one.
 */
function rendered() {
  return act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

/** Pretends the window is a phone: the app's mobile query is (max-width: 767px). */
function emulatePhoneViewport() {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: /max-width:\s*767px/.test(query),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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

  it("draws an event that began before the visible week at the top of its first day", async () => {
    // Sun 6 Dec 23:00 to Mon 7 Dec 01:00 in Kyiv: the week starts on Monday.
    stubCalendar([
      calendarEvent({
        start_time: "2026-12-06T21:00:00Z",
        end_time: "2026-12-06T23:00:00Z",
      }),
    ])
    renderCalendar()

    const monday = await screen.findByRole("group", { name: "Mon 7 Dec" })
    const chip = await within(monday).findByRole("button", {
      name: "Standup, 23:00 – 01:00",
    })
    expect(chip.style.top).toBe("0rem")
  })

  it("lays out back-to-back short events side by side", async () => {
    // 09:00-09:15 and 09:15-09:30 in Kyiv: each is drawn taller than its
    // 15 minutes, so the two chips would cover each other.
    stubCalendar([
      calendarEvent({
        id: 1,
        title: "First",
        start_time: "2026-12-07T07:00:00Z",
        end_time: "2026-12-07T07:15:00Z",
      }),
      calendarEvent({
        id: 2,
        title: "Second",
        start_time: "2026-12-07T07:15:00Z",
        end_time: "2026-12-07T07:30:00Z",
      }),
      calendarEvent({
        id: 3,
        title: "Later",
        start_time: "2026-12-07T09:00:00Z",
        end_time: "2026-12-07T09:15:00Z",
      }),
    ])
    renderCalendar()

    const monday = await screen.findByRole("group", { name: "Mon 7 Dec" })
    const first = await within(monday).findByRole("button", {
      name: "First, 09:00 – 09:15",
    })
    const second = within(monday).getByRole("button", {
      name: "Second, 09:15 – 09:30",
    })
    const later = within(monday).getByRole("button", {
      name: "Later, 11:00 – 11:15",
    })
    // The chips share the width; the stylesheet turns the column into left and width.
    const place = (chip: HTMLElement) => [
      chip.style.getPropertyValue("--column"),
      chip.style.getPropertyValue("--columns"),
    ]
    expect(place(first)).toEqual(["0", "2"])
    expect(place(second)).toEqual(["1", "2"])
    // A chip that overlaps nothing keeps the whole width.
    expect(place(later)).toEqual(["0", "1"])
    // A chip in a later column paints over the right edge of its left
    // neighbour's focus ring; the focused one must come up above it. jsdom
    // does not paint, so the class is the handle.
    expect(first).toHaveClass("focus-visible:z-10")
    expect(second).toHaveClass("focus-visible:z-10")
  })

  it("wraps a title over the lines its chip has room for", async () => {
    // 10:00-12:00 in Kyiv: 94 px, less 6 px of border and padding, is 5 lines
    // of 16 px. jsdom does not lay out, so the classes and --lines are the handle.
    stubCalendar([
      calendarEvent({
        title: "Sprint planning with the whole design team",
        start_time: "2026-12-07T08:00:00Z",
        end_time: "2026-12-07T10:00:00Z",
      }),
    ])
    renderCalendar()

    const chip = await screen.findByRole("button", {
      name: "Sprint planning with the whole design team, 10:00 – 12:00",
    })
    const title = within(chip).getByText(
      "Sprint planning with the whole design team"
    )
    expect(title).not.toHaveClass("truncate")
    // shrink-0: in the column the title keeps its lines and the time below
    // is cut off, not the other way round (seen in a browser: a 1-hour chip
    // squeezed a long title to one line to show the time).
    expect(title).toHaveClass(
      "line-clamp-(--lines)",
      "wrap-anywhere",
      "shrink-0"
    )
    // The text is exactly 5 lines tall: the time shows on a line the title
    // leaves free, or not at all.
    const text = title.parentElement!
    expect(text.style.getPropertyValue("--lines")).toBe("5")
    expect(text).toHaveClass("max-h-[calc(var(--lines)*1rem)]")
  })

  it("counts the lines from the height a chip is drawn at", async () => {
    stubCalendar([
      // 50 minutes is 38 px: the shortest chip that is not compact, 2 lines.
      calendarEvent({
        id: 1,
        title: "Review",
        start_time: "2026-12-07T06:00:00Z",
        end_time: "2026-12-07T06:50:00Z",
      }),
      // Standup 09:45 pushes a 90-minute event 6 px down: 64 px, so 3 lines
      // (its full 70 px would give 4).
      calendarEvent({
        id: 2,
        title: "Standup",
        start_time: "2026-12-07T07:45:00Z",
        end_time: "2026-12-07T08:00:00Z",
      }),
      calendarEvent({
        id: 3,
        title: "Workshop",
        start_time: "2026-12-07T08:00:00Z",
        end_time: "2026-12-07T09:30:00Z",
      }),
    ])
    renderCalendar()

    const lines = async (name: string) => {
      const chip = await screen.findByRole("button", { name })
      return within(chip)
        .getByText(name.split(",")[0])
        .parentElement!.style.getPropertyValue("--lines")
    }
    expect(await lines("Review, 08:00 – 08:50")).toBe("2")
    expect(await lines("Workshop, 10:00 – 11:30")).toBe("3")
  })

  it("scrolls to the working day at the root font size", async () => {
    // A larger default font: 1rem is 20 px. Other elements keep jsdom's styles.
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) =>
        element === document.documentElement
          ? ({ fontSize: "20px" } as CSSStyleDeclaration)
          : real(element, pseudo)
    )
    stubCalendar()
    renderCalendar()

    const hour = await screen.findByRole("button", {
      name: "New event at 10:00, Mon 7 Dec",
    })
    // The working day starts at 09:00, so 08:00 is at the top, less 0.75rem
    // for its label: (8 x 3 - 0.75) x 20 px.
    expect(hour.closest(".overflow-y-auto")!.scrollTop).toBe(465)
  })

  it("sizes the hour rows in rem, like the text in them", async () => {
    stubCalendar()
    renderCalendar()

    const hour = await screen.findByRole("button", {
      name: "New event at 10:00, Mon 7 Dec",
    })
    expect(hour.style.height).toBe("3rem")
  })

  it("keeps a month chip's title on one line", async () => {
    stubCalendar([calendarEvent()])
    renderCalendar("?view=month&date=2026-12-07")

    const chip = await screen.findByRole("button", {
      name: "Standup, 00:30 – 01:30",
    })
    expect(within(chip).getByText("Standup")).toHaveClass("truncate")
  })

  it("draws a long event after a short one at full width, just below it", async () => {
    // Standup 09:45-10:00 in Kyiv is drawn 18 px tall, 6 px past 10:00.
    stubCalendar([
      calendarEvent({
        id: 1,
        title: "Standup",
        start_time: "2026-12-07T07:45:00Z",
        end_time: "2026-12-07T08:00:00Z",
      }),
      calendarEvent({
        id: 2,
        title: "Planning",
        start_time: "2026-12-07T08:00:00Z",
        end_time: "2026-12-07T10:00:00Z",
      }),
    ])
    renderCalendar()

    const monday = await screen.findByRole("group", { name: "Mon 7 Dec" })
    const standup = await within(monday).findByRole("button", {
      name: "Standup, 09:45 – 10:00",
    })
    const planning = within(monday).getByRole("button", {
      name: "Planning, 10:00 – 12:00",
    })
    expect(standup.style.getPropertyValue("--columns")).toBe("1")
    expect(planning.style.getPropertyValue("--columns")).toBe("1")
    // In rem (3rem an hour), so a larger default font scales the grid with
    // its text (#130): 09:45 is 29.25rem down, the standup ends at 30.375rem.
    expect(standup.style.top).toBe("29.25rem")
    expect(standup.style.height).toBe("1.125rem")
    // 10:00 is 30rem; the planning starts 0.375rem (6 px at 16 px) lower and
    // is as much shorter.
    expect(planning.style.top).toBe("30.375rem")
    expect(planning.style.height).toBe("5.5rem")
  })

  it("shows a short event on one line", async () => {
    stubCalendar([
      calendarEvent({
        id: 1,
        title: "Quick",
        start_time: "2026-12-07T07:00:00Z",
        end_time: "2026-12-07T07:15:00Z",
      }),
      calendarEvent({
        id: 2,
        title: "Long",
        start_time: "2026-12-07T09:00:00Z",
        end_time: "2026-12-07T10:00:00Z",
      }),
      // 48 minutes draw 36.4 px: too short for two lines (38 px).
      calendarEvent({
        id: 3,
        title: "Mid",
        start_time: "2026-12-07T12:00:00Z",
        end_time: "2026-12-07T12:48:00Z",
      }),
    ])
    renderCalendar()

    const monday = await screen.findByRole("group", { name: "Mon 7 Dec" })
    const quick = await within(monday).findByRole("button", {
      name: "Quick, 09:00 – 09:15",
    })
    const long = within(monday).getByRole("button", {
      name: "Long, 11:00 – 12:00",
    })
    expect(quick).toHaveAttribute("data-compact")
    // The title and the start time share one line element.
    expect(quick).toHaveTextContent("Quick 09:00")
    expect(within(quick).getByText("Quick").parentElement).toHaveTextContent(
      "Quick 09:00"
    )
    // The title keeps its room: the start time shows only in a chip wide
    // enough for both (jsdom has no container queries: check the classes).
    const time = within(quick).getByText("09:00")
    expect(time).toHaveClass("hidden", "@[6rem]:block")
    expect(within(quick).getByText("Quick")).not.toHaveClass("hidden")
    expect(
      within(monday).getByRole("button", { name: "Mid, 14:00 – 14:48" })
    ).toHaveAttribute("data-compact")
    expect(long).not.toHaveAttribute("data-compact")
    expect(long).toHaveTextContent("Long11:00 – 12:00")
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

  it("shows three days from the chosen day and steps by three", async () => {
    stubCalendar([calendarEvent()])
    const { router } = renderCalendar()
    const user = userEvent.setup()
    await heading("7 – 13 Dec 2026")

    await user.click(screen.getByRole("button", { name: "3 days" }))
    expect(await heading("7 – 9 Dec 2026")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?view=3day&date=2026-12-07")
    expect(
      screen.getAllByRole("group", { name: /^\w{3} \d{1,2} \w{3}$/ })
    ).toHaveLength(3)
    expect(
      await screen.findByRole("button", { name: "Standup, 00:30 – 01:30" })
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Next 3 days" }))
    expect(await heading("10 – 12 Dec 2026")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Previous 3 days" }))
    expect(await heading("7 – 9 Dec 2026")).toBeInTheDocument()
  })

  it("opens three days on a phone when the URL names no view", async () => {
    emulatePhoneViewport()
    stubCalendar()
    renderCalendar("?date=2026-12-07")

    expect(await heading("7 – 9 Dec 2026")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "3 days" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
  })

  it("keeps three days when a phone turns wider", async () => {
    // A phone turned to landscape: the mobile query stops matching.
    let phone = true
    const listeners = new Set<EventListener>()
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: phone && /max-width:\s*767px/.test(query),
          media: query,
          onchange: null,
          addEventListener: (_: string, listener: EventListener) => {
            listeners.add(listener)
          },
          removeEventListener: (_: string, listener: EventListener) => {
            listeners.delete(listener)
          },
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList
    )
    stubCalendar()
    renderCalendar("?date=2026-12-07")
    expect(await heading("7 – 9 Dec 2026")).toBeInTheDocument()

    phone = false
    act(() => listeners.forEach((listener) => listener(new Event("change"))))
    await rendered()

    expect(
      screen.getByRole("heading", { level: 1, name: "7 – 9 Dec 2026" })
    ).toBeInTheDocument()
  })

  it("keeps the view the URL names on a phone", async () => {
    emulatePhoneViewport()
    stubCalendar()
    renderCalendar("?view=week&date=2026-12-07")

    expect(await heading("7 – 13 Dec 2026")).toBeInTheDocument()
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

    expect(await loadingEvents()).toBeInTheDocument()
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
        return fail ? apiError(500, "x", "boom") : json(200, [calendarEvent()])
      },
    })
    renderCalendar()
    const user = userEvent.setup()

    expect(await loadingEvents()).toBeInTheDocument()
    release()
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("Could not load events")
    expect(alert).toHaveTextContent("boom")

    fail = false
    await user.click(within(alert).getByRole("button", { name: "Try again" }))
    expect(
      await screen.findByRole("button", { name: "Standup, 00:30 – 01:30" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("keeps the events on screen and says so when refreshing them fails", async () => {
    let fail = false
    let gate: Promise<void> | null = null
    stubCalendar([calendarEvent()], {
      "GET /api/v1/schedule": async () => {
        if (gate) await gate
        return fail ? apiError(500, "x", "boom") : json(200, [calendarEvent()])
      },
    })
    const { queryClient } = renderCalendar()
    const user = userEvent.setup()
    const standup = { name: "Standup, 00:30 – 01:30" }
    await screen.findByRole("button", standup)

    fail = true
    await act(() => queryClient.refetchQueries({ queryKey: scheduleKey }))

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("Could not refresh events")
    expect(screen.getByRole("button", standup)).toBeInTheDocument()

    fail = false
    let release: () => void = () => {}
    gate = new Promise<void>((resolve) => (release = resolve))
    const retry = within(alert).getByRole("button", { name: "Try again" })
    await user.click(retry)

    // While the retry runs, the button waits with a spinner, as in ErrorState.
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"))
    expect(retry.querySelector('[data-slot="spinner"]')).not.toBeNull()
    release()
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  })

  it("shows the error with a retry when the settings cannot be loaded", async () => {
    let fail = true
    stubCalendar([], {
      "GET /api/v1/users/me/settings": () =>
        fail ? apiError(500, "x", "boom") : json(200, kyivSettings),
    })
    renderCalendar()
    const user = userEvent.setup()

    const alert = await screen.findByRole("alert")
    expect(
      within(alert).getByRole("heading", {
        level: 1,
        name: "Could not load your settings",
      })
    ).toBeInTheDocument()
    expect(alert).toHaveTextContent("boom")

    fail = false
    await user.click(within(alert).getByRole("button", { name: "Try again" }))
    expect(await heading("7 – 13 Dec 2026")).toBeInTheDocument()
  })

  it("keeps the calendar and an open event form when refreshing the settings fails (#93)", async () => {
    let fail = false
    stubCalendar([], {
      "GET /api/v1/users/me/settings": () =>
        fail ? apiError(500, "x", "boom") : json(200, kyivSettings),
    })
    const { queryClient } = renderCalendar()
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole("button", {
        name: "New event at 10:00, Mon 7 Dec",
      })
    )
    const form = await screen.findByRole("dialog")
    await user.type(within(form).getByLabelText("Title"), "Draft")

    // As on window focus after a short outage: a refetch with data in cache.
    fail = true
    await act(() => queryClient.refetchQueries({ queryKey: settingsKey }))
    expect(queryClient.getQueryState(settingsKey)?.status).toBe("error")
    await rendered()

    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("dialog")).toBe(form)
    expect(within(form).getByLabelText("Title")).toHaveValue("Draft")
  })
})
