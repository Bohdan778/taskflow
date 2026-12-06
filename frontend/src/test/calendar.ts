import { configure } from "@testing-library/react"
import { vi } from "vitest"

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

export const kyivSettings = {
  timezone: "Europe/Kyiv",
  work_day_start: "09:00:00",
  work_day_end: "18:00:00",
  work_days: [1, 2, 3, 4, 5],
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
