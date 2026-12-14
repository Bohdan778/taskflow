import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { calendarEvent } from "@/test/calendar"
import {
  allowSlowDashboardRenders,
  dashboard,
  renderDashboard,
  stubDashboard,
} from "@/test/dashboard"
import { apiError, json } from "@/test/render-app"
import { task } from "@/test/tasks"

allowSlowDashboardRenders()

function region(name: string) {
  return screen.getByRole("region", { name })
}

const full = dashboard({
  today: {
    tasks: [
      task({ id: 11, title: "Write report", due_at: "2026-12-08T15:00:00Z" }),
    ],
    total: 1,
  },
  overdue: {
    tasks: [
      task({ id: 12, title: "Pay rent", due_at: "2026-12-05T10:00:00Z" }),
    ],
    total: 4,
  },
  upcoming: {
    // Thursday 10 Dec, 23:59 in Kyiv.
    tasks: [task({ id: 13, title: "Ship v1", due_at: "2026-12-10T21:59:00Z" })],
    total: 1,
  },
  events_today: [
    // 09:00-09:30 in Kyiv.
    calendarEvent({
      id: 1,
      title: "Standup",
      start_time: "2026-12-08T07:00:00Z",
      end_time: "2026-12-08T07:30:00Z",
    }),
  ],
  upcoming_events: {
    events: [
      // Wednesday 9 Dec, 10:00-11:00 in Kyiv.
      calendarEvent({
        id: 2,
        title: "Planning",
        start_time: "2026-12-09T08:00:00Z",
        end_time: "2026-12-09T09:00:00Z",
      }),
    ],
    total: 1,
  },
  board: [
    {
      status: "todo",
      total: 5,
      tasks: [task({ id: 21, title: "Plan sprint" })],
    },
    {
      status: "in_progress",
      total: 1,
      tasks: [task({ id: 22, title: "Fix login", status: "in_progress" })],
    },
    { status: "done", total: 0, tasks: [] },
  ],
  progress: { planned: 3, completed: 2 },
})

describe("Dashboard page", () => {
  // Quick add takes today from the clock: the stubbed dashboards are for
  // Tuesday 8 Dec in Kyiv, so the clock says that day (12:00 there). Only
  // Date is faked; timers stay real for Testing Library.
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-08T10:00:00Z"),
    })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("shows the day's blocks", async () => {
    stubDashboard(() => full)
    renderDashboard()

    expect(
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument()
    expect(await screen.findByText(/Tuesday, 8 December/)).toBeInTheDocument()

    const progress = region("Daily progress")
    expect(within(progress).getByText("2 of 3 done")).toBeInTheDocument()
    expect(within(progress).getByRole("progressbar")).toBeInTheDocument()
    const stat = (name: string) =>
      within(progress).getByText(name, { selector: "dt" }).nextElementSibling
    expect(stat("Overdue")).toHaveTextContent("4")
    expect(stat("In progress")).toHaveTextContent("1")
    expect(stat("Events today")).toHaveTextContent("1")

    const today = region("Today")
    expect(
      within(today).getByRole("link", { name: /Write report/ })
    ).toHaveAttribute("href", "/tasks/11")
    expect(
      within(today).getByRole("heading", { name: "Overdue" })
    ).toBeInTheDocument()
    expect(
      within(today).getByRole("link", { name: /Pay rent/ })
    ).toHaveAttribute("href", "/tasks/12")
    expect(
      within(today).getByRole("link", { name: "3 more overdue" })
    ).toHaveAttribute("href", "/tasks?due=overdue")

    const schedule = region("Today's schedule")
    expect(within(schedule).getByText("09:00–09:30")).toBeInTheDocument()
    expect(within(schedule).getByText("Standup")).toBeInTheDocument()

    const upcoming = region("Upcoming")
    const wednesday = within(upcoming).getByRole("heading", {
      name: "Wed 9 Dec",
    })
    expect(wednesday.parentElement).toHaveTextContent("10:00–11:00Planning")
    const thursday = within(upcoming).getByRole("heading", {
      name: "Thu 10 Dec",
    })
    expect(thursday.parentElement).toHaveTextContent("Due 23:59Ship v1")

    const board = region("Board")
    expect(within(board).getByText("To do").parentElement).toHaveTextContent(
      "5"
    )
    expect(
      within(board).getByRole("link", { name: /Plan sprint/ })
    ).toHaveAttribute("href", "/tasks/21")
    expect(
      within(board).getByRole("link", { name: "Open board" })
    ).toHaveAttribute("href", "/tasks")

    expect(
      within(region("AI Assistant")).getByRole("link", {
        name: "Open assistant",
      })
    ).toHaveAttribute("href", "/assistant")
  })

  it("marks a task done from Today and reloads the dashboard", async () => {
    const user = userEvent.setup()
    let shown = full
    const { requests } = stubDashboard(() => shown, {
      "PATCH /api/v1/tasks/11/status": async (request) => {
        const body = await request.json()
        shown = dashboard({ progress: { planned: 3, completed: 3 } })
        return json(200, task({ id: 11, title: "Write report", ...body }))
      },
    })
    renderDashboard()

    const today = await screen.findByRole("region", { name: "Today" })
    await user.click(
      within(today).getByRole("button", { name: "Mark Write report as done" })
    )

    expect(await screen.findByText("3 of 3 done")).toBeInTheDocument()
    const patch = requests.find((r) => r.method === "PATCH")!
    expect(await patch.json()).toEqual({ status: "done" })
    expect(within(region("Today")).queryByText("Write report")).toBeNull()
  })

  it("keeps a task marked while the dashboard reloads", async () => {
    const user = userEvent.setup()
    let release = () => {}
    const reload = new Promise<void>((resolve) => (release = resolve))
    let loads = 0
    stubDashboard(() => full, {
      "GET /api/v1/dashboard": async () => {
        loads += 1
        if (loads > 1) await reload
        return json(200, loads > 1 ? dashboard() : full)
      },
      "PATCH /api/v1/tasks/11/status": () =>
        json(200, task({ id: 11, title: "Write report", status: "done" })),
    })
    renderDashboard()

    const today = await screen.findByRole("region", { name: "Today" })
    const button = within(today).getByRole("button", {
      name: "Mark Write report as done",
    })
    await user.click(button)

    await waitFor(() => expect(loads).toBe(2))
    expect(button).toBeDisabled()
    release()
    await waitFor(() =>
      expect(within(region("Today")).queryByText("Write report")).toBeNull()
    )
  })

  it("says which event is on now and which is next", async () => {
    stubDashboard(() =>
      dashboard({
        events_today: [
          // 11:30-12:30 in Kyiv: on now (the clock says 12:00).
          calendarEvent({
            id: 1,
            title: "Review",
            start_time: "2026-12-08T09:30:00Z",
            end_time: "2026-12-08T10:30:00Z",
          }),
          // 14:00-15:00 and 16:00-17:00: only the first is next.
          calendarEvent({
            id: 2,
            title: "Lunch talk",
            start_time: "2026-12-08T12:00:00Z",
            end_time: "2026-12-08T13:00:00Z",
          }),
          calendarEvent({
            id: 3,
            title: "Gym",
            start_time: "2026-12-08T14:00:00Z",
            end_time: "2026-12-08T15:00:00Z",
          }),
        ],
      })
    )
    renderDashboard()

    const schedule = await screen.findByRole("region", {
      name: "Today's schedule",
    })
    const link = (name: RegExp) => within(schedule).getByRole("link", { name })
    expect(link(/Review/)).toHaveTextContent("Now")
    expect(link(/Lunch talk/)).toHaveTextContent("Next")
    expect(link(/Gym/)).not.toHaveTextContent(/Now|Next/)
  })

  it("moves Now and Next on as the clock goes", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval"],
      now: new Date("2026-12-08T10:00:00Z"),
    })
    stubDashboard(() =>
      dashboard({
        events_today: [
          // 11:30-12:30 in Kyiv, then 14:00-15:00.
          calendarEvent({
            id: 1,
            title: "Review",
            start_time: "2026-12-08T09:30:00Z",
            end_time: "2026-12-08T10:30:00Z",
          }),
          calendarEvent({
            id: 2,
            title: "Lunch talk",
            start_time: "2026-12-08T12:00:00Z",
            end_time: "2026-12-08T13:00:00Z",
          }),
        ],
      })
    )
    renderDashboard()
    const schedule = await screen.findByRole("region", {
      name: "Today's schedule",
    })
    const link = (name: RegExp) => within(schedule).getByRole("link", { name })
    expect(link(/Review/)).toHaveTextContent("Now")

    // 12:31 in Kyiv: Review is over.
    act(() => {
      vi.setSystemTime(new Date("2026-12-08T10:31:00Z"))
      vi.advanceTimersByTime(60_000)
    })

    expect(link(/Review/)).not.toHaveTextContent(/Now|Next/)
    expect(link(/Lunch talk/)).toHaveTextContent("Next")
  })

  it("says when a block has nothing", async () => {
    stubDashboard()
    renderDashboard()

    expect(
      await screen.findByText("Nothing planned for today")
    ).toBeInTheDocument()
    expect(screen.getByText("Nothing due today")).toBeInTheDocument()
    expect(screen.getByText("No events today")).toBeInTheDocument()
    expect(screen.getByText("Nothing in the next 7 days")).toBeInTheDocument()
  })

  it("shows upcoming days only as far as both cut lists reach", async () => {
    // The server sends 10 of 12 deadlines, all on Wednesday 9 Dec (10:00 to
    // 19:00 in Kyiv); the event on Monday 14 Dec comes after the two hidden
    // deadlines may fall, so that day cannot be shown as complete.
    const deadlines = Array.from({ length: 10 }, (_, n) =>
      task({
        id: 300 + n,
        title: `Deadline ${n}`,
        due_at: `2026-12-09T${String(8 + n).padStart(2, "0")}:00:00Z`,
      })
    )
    stubDashboard(() =>
      dashboard({
        upcoming: { tasks: deadlines, total: 12 },
        upcoming_events: {
          events: [
            calendarEvent({
              id: 9,
              title: "Offsite",
              start_time: "2026-12-14T08:00:00Z",
              end_time: "2026-12-14T09:00:00Z",
            }),
          ],
          total: 1,
        },
      })
    )
    renderDashboard()

    const upcoming = await screen.findByRole("region", { name: "Upcoming" })
    expect(
      within(upcoming).getByRole("heading", { name: "Wed 9 Dec" })
    ).toBeInTheDocument()
    expect(within(upcoming).queryByText("Offsite")).toBeNull()
    expect(
      within(upcoming).getByRole("link", { name: "2 more deadlines" })
    ).toHaveAttribute("href", "/tasks")
    expect(
      within(upcoming).getByRole("link", { name: "1 more event" })
    ).toHaveAttribute("href", "/calendar")
  })

  it("gives the date of an event's start or end on another day", async () => {
    stubDashboard(() =>
      dashboard({
        events_today: [
          // From 22:00 on Monday to 02:00 today, in Kyiv.
          calendarEvent({
            id: 1,
            title: "Night shift",
            start_time: "2026-12-07T20:00:00Z",
            end_time: "2026-12-08T00:00:00Z",
          }),
          // From 09:00 today to 09:00 on Friday.
          calendarEvent({
            id: 2,
            title: "Conference",
            start_time: "2026-12-08T07:00:00Z",
            end_time: "2026-12-11T07:00:00Z",
          }),
          // 22:00 to midnight: the midnight closes today.
          calendarEvent({
            id: 3,
            title: "Release",
            start_time: "2026-12-08T20:00:00Z",
            end_time: "2026-12-08T22:00:00Z",
          }),
        ],
        upcoming_events: {
          events: [
            // From 23:00 on Thursday 31 Dec to 01:00 in the next year.
            calendarEvent({
              id: 4,
              title: "New Year",
              start_time: "2026-12-31T21:00:00Z",
              end_time: "2026-12-31T23:00:00Z",
            }),
          ],
          total: 1,
        },
      })
    )
    renderDashboard()

    const schedule = await screen.findByRole("region", {
      name: "Today's schedule",
    })
    const row = (title: string) =>
      within(schedule).getByRole("link", { name: new RegExp(title) })
    expect(row("Night shift")).toHaveTextContent("7 Dec 22:00 – 02:00")
    expect(row("Conference")).toHaveTextContent("09:00 – 11 Dec 09:00")
    expect(row("Release")).toHaveTextContent("22:00–00:00")
    expect(
      within(region("Upcoming")).getByRole("link", { name: /New Year/ })
    ).toHaveTextContent("23:00 – 1 Jan 2027 01:00")
  })

  it("gives the year of a task overdue since another year", async () => {
    stubDashboard(() =>
      dashboard({
        overdue: {
          tasks: [
            task({ id: 1, title: "Old", due_at: "2025-12-08T10:00:00Z" }),
            task({ id: 2, title: "Recent", due_at: "2026-12-07T10:00:00Z" }),
          ],
          total: 2,
        },
      })
    )
    renderDashboard()

    const today = await screen.findByRole("region", { name: "Today" })
    expect(within(today).getByRole("link", { name: /Old/ })).toHaveTextContent(
      "Mon 8 Dec 2025"
    )
    expect(
      within(today).getByRole("link", { name: /Recent/ }).textContent
    ).toBe("RecentMon 7 Dec")
  })

  it("links to the rest of today's tasks", async () => {
    stubDashboard(() =>
      dashboard({
        today: {
          tasks: [
            task({ id: 1, title: "One", due_at: "2026-12-08T15:00:00Z" }),
          ],
          total: 3,
        },
      })
    )
    renderDashboard()

    expect(
      await screen.findByRole("link", { name: "2 more due today" })
    ).toHaveAttribute("href", "/tasks")
  })

  it("adds a task due tomorrow", async () => {
    const user = userEvent.setup()
    const { requests } = stubDashboard(undefined, {
      "POST /api/v1/tasks": async (request) =>
        json(200, task({ id: 53, ...(await request.json()) })),
    })
    renderDashboard()

    const quickAdd = await screen.findByRole("region", { name: "Quick add" })
    await user.type(within(quickAdd).getByLabelText("Task title"), "Soon")
    await user.selectOptions(within(quickAdd).getByLabelText("Due"), "Tomorrow")
    await user.click(within(quickAdd).getByRole("button", { name: "Add task" }))

    await waitFor(() =>
      expect(requests.some((r) => r.method === "POST")).toBe(true)
    )
    const post = requests.find((r) => r.method === "POST")!
    // 23:59 on Wednesday 9 Dec in Kyiv.
    expect((await post.json()).due_at).toBe("2026-12-09T21:59:00.000Z")
  })

  it("says why a task was not added and keeps its title", async () => {
    const user = userEvent.setup()
    stubDashboard(undefined, {
      "POST /api/v1/tasks": () =>
        apiError(409, "conflict", "You have too many tasks"),
    })
    renderDashboard()

    const quickAdd = await screen.findByRole("region", { name: "Quick add" })
    const title = within(quickAdd).getByLabelText("Task title")
    await user.type(title, "One more{Enter}")

    const error = await within(quickAdd).findByRole("alert")
    expect(error).toHaveTextContent("You have too many tasks")
    expect(title).toHaveAttribute("aria-invalid", "true")
    expect(title).toHaveAccessibleDescription("You have too many tasks")
    expect(title).toHaveValue("One more")

    // Typing takes the error away.
    await user.type(title, "!")
    expect(within(quickAdd).queryByRole("alert")).toBeNull()
    expect(title).not.toHaveAttribute("aria-invalid")
  })

  it("adds a task due today and reloads the dashboard", async () => {
    const user = userEvent.setup()
    let shown = dashboard()
    const { requests } = stubDashboard(() => shown, {
      "POST /api/v1/tasks": async (request) => {
        const body = await request.json()
        const created = task({ id: 50, ...body })
        shown = dashboard({
          today: { tasks: [created], total: 1 },
          progress: { planned: 1, completed: 0 },
        })
        return json(200, created)
      },
    })
    renderDashboard()

    const quickAdd = await screen.findByRole("region", { name: "Quick add" })
    await user.type(within(quickAdd).getByLabelText("Task title"), "Buy milk")
    await user.selectOptions(within(quickAdd).getByLabelText("Due"), "Today")
    await user.click(within(quickAdd).getByRole("button", { name: "Add task" }))

    expect(
      await within(region("Today")).findByRole("link", { name: /Buy milk/ })
    ).toBeInTheDocument()
    const post = requests.find((r) => r.method === "POST")!
    // 23:59 on Tuesday 8 Dec in Kyiv (UTC+2).
    expect(await post.json()).toEqual({
      title: "Buy milk",
      priority: 3,
      due_at: "2026-12-08T21:59:00.000Z",
    })
    expect(within(quickAdd).getByLabelText("Task title")).toHaveValue("")
    expect(within(quickAdd).getByRole("status")).toHaveTextContent(
      'Added "Buy milk"'
    )
  })

  it("takes today when the task is added, not when the page loaded", async () => {
    // 00:30 on Wednesday 9 Dec in Kyiv; the dashboard was loaded for Tuesday.
    vi.setSystemTime(new Date("2026-12-08T22:30:00Z"))
    const user = userEvent.setup()
    const { requests } = stubDashboard(undefined, {
      "POST /api/v1/tasks": async (request) =>
        json(200, task({ id: 52, ...(await request.json()) })),
    })
    renderDashboard()

    const quickAdd = await screen.findByRole("region", { name: "Quick add" })
    await user.type(within(quickAdd).getByLabelText("Task title"), "Late one")
    await user.selectOptions(within(quickAdd).getByLabelText("Due"), "Today")
    await user.click(within(quickAdd).getByRole("button", { name: "Add task" }))

    await waitFor(() =>
      expect(requests.some((r) => r.method === "POST")).toBe(true)
    )
    const post = requests.find((r) => r.method === "POST")!
    // 23:59 on Wednesday 9 Dec in Kyiv, not Tuesday.
    expect((await post.json()).due_at).toBe("2026-12-09T21:59:00.000Z")
  })

  it("adds a task without a due date", async () => {
    const user = userEvent.setup()
    const { requests } = stubDashboard(undefined, {
      "POST /api/v1/tasks": async (request) =>
        json(200, task({ id: 51, ...(await request.json()) })),
    })
    renderDashboard()

    const quickAdd = await screen.findByRole("region", { name: "Quick add" })
    await user.type(
      within(quickAdd).getByLabelText("Task title"),
      "Call mom{Enter}"
    )

    await waitFor(() =>
      expect(requests.some((r) => r.method === "POST")).toBe(true)
    )
    const post = requests.find((r) => r.method === "POST")!
    expect(await post.json()).toEqual({ title: "Call mom", priority: 3 })
  })

  it("shows an error with Try again when the dashboard fails", async () => {
    stubDashboard(() => apiError(403, "forbidden", "Not allowed"))
    renderDashboard()

    expect(
      await screen.findByText("Could not load the dashboard")
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Try again" })
    ).toBeInTheDocument()
  })
})
