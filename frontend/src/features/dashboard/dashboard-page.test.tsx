import { screen, waitFor, within } from "@testing-library/react"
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
    ).toHaveAttribute("href", "/tasks")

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
