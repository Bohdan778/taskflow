import { cleanup, configure, screen } from "@testing-library/react"
import { beforeAll, vi } from "vitest"

import { tokenStore } from "@/lib/auth/token-store"
import {
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

/**
 * A week grid is a few hundred buttons, and role queries compute each one's
 * name. Alone these tests take well under a second, but a full parallel run
 * on a busy machine slows them several times over, past the default 1 s for
 * findBy* and 5 s per test. Call this at the top of a calendar test file
 * (vitest isolates files, so the limits change for that file only).
 */
export function allowSlowCalendarRenders() {
  configure({ asyncUtilTimeout: 3000 })
  vi.setConfig({ testTimeout: 15_000 })
}

const WARM_UP_TIMEOUT_MS = 15_000

/**
 * The first render of the calendar in a file is the slowest by far, most
 * likely because its code still runs cold (#98). Under six parallel runs it
 * took 295-1660 ms until the grid, against about 130 ms for the next render
 * in the same file, and naming the hour buttons 50-1000 ms against 15-50 ms.
 * Inside the first test that cost came out of one findBy* limit, so on a
 * busy machine only that test missed the hour button.
 * Rendering the calendar once here, with its own limit, pays the cost before
 * any test starts, so every test gets the same margin. A calendar that never
 * renders now fails here, after WARM_UP_TIMEOUT_MS, with the findByRole error
 * and a DOM dump, and Vitest skips the file's tests. Unlike the import in
 * bootstrap.test (#97), this covers the whole file, even tests that never
 * reach the grid: one warm-up error reads better than a dozen identical
 * ones. Call it at the top of a calendar test file, next to
 * allowSlowCalendarRenders().
 */
export function warmUpCalendar() {
  beforeAll(async () => {
    stubCalendar()
    renderCalendar()
    // The query that missed in #98: it also names every hour button once.
    await screen.findByRole(
      "button",
      { name: "New event at 10:00, Mon 7 Dec" },
      { timeout: WARM_UP_TIMEOUT_MS }
    )
    // What setup.ts does after each test: no render, stub or session leaks.
    cleanup()
    vi.unstubAllGlobals()
    tokenStore.clearToken("logout")
  }, WARM_UP_TIMEOUT_MS + 5000)
}

export const kyivSettings = {
  timezone: "Europe/Kyiv",
  work_day_start: "09:00:00",
  work_day_end: "18:00:00",
  work_days: [1, 2, 3, 4, 5],
  // The reminders as the server gives a new user (#32, #201).
  remind_task_due: true,
  task_due_lead_minutes: 60,
  remind_event_start: true,
  event_start_lead_minutes: 15,
  morning_plan: true,
  evening_summary: true,
  remind_habits: true,
  habit_reminder_time: "20:00:00",
}

export type TestEvent = {
  id: number
  title: string
  description: string | null
  start_time: string
  end_time: string
  task_id: number | null
}

export function calendarEvent(overrides: Partial<TestEvent> = {}): TestEvent {
  return {
    id: 1,
    title: "Standup",
    description: null,
    // Tuesday 8 Dec, 00:30-01:30 in Kyiv.
    start_time: "2026-12-07T22:30:00Z",
    end_time: "2026-12-07T23:30:00Z",
    task_id: null,
    ...overrides,
  }
}

/**
 * Stubs the calendar's API. GET /schedule answers like the server: the
 * events (read at call time, so a test can change the array) that intersect
 * ?start&end. Every listed URL is recorded.
 */
export function stubCalendar(
  events: TestEvent[] = [],
  extra: Record<string, Handler> = {}
) {
  const listed: URL[] = []
  const fetchMock = stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/users/me/settings": () => json(200, kyivSettings),
    "GET /api/v1/schedule": (request) => {
      const url = new URL(request.url)
      listed.push(url)
      const start = url.searchParams.get("start")
      const end = url.searchParams.get("end")
      return json(
        200,
        events.filter(
          (e) =>
            (start === null || new Date(e.end_time) > new Date(start)) &&
            (end === null || new Date(e.start_time) < new Date(end))
        )
      )
    },
    ...extra,
  })
  return { listed, fetchMock }
}

export function renderCalendar(search = "?view=week&date=2026-12-07") {
  return renderApp(`/calendar${search}`, { token: "tok" })
}
