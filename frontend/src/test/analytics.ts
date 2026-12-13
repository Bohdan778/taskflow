import { configure } from "@testing-library/react"
import { vi } from "vitest"

import type { components } from "@/lib/api"
import {
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

type AnalyticsPeriod = components["schemas"]["AnalyticsPeriod"]
type Kind = "week" | "month" | "year"

/** "Today" for the stubbed server: Monday 7 Dec 2026. */
export const TODAY = "2026-12-07"

const day = (value: Date) => value.toISOString().slice(0, 10)
const utc = (text: string) => new Date(`${text}T00:00:00Z`)
const addDays = (text: string, days: number) =>
  day(new Date(utc(text).getTime() + days * 86_400_000))

/** The first and last day of the week (from Monday), month or year of a day. */
export function periodBounds(kind: Kind, date: string): [string, string] {
  if (kind === "year")
    return [`${date.slice(0, 4)}-01-01`, `${date.slice(0, 4)}-12-31`]
  if (kind === "month") {
    const first = `${date.slice(0, 7)}-01`
    const next = new Date(utc(first))
    next.setUTCMonth(next.getUTCMonth() + 1)
    return [first, addDays(day(next), -1)]
  }
  const weekday = (utc(date).getUTCDay() + 6) % 7 // Monday 0
  const monday = addDays(date, -weekday)
  return [monday, addDays(monday, 6)]
}

/**
 * GET /analytics/period for a period, as the server would shape it: buckets
 * by day up to 31 days, by week (from Monday, the first cut by the start)
 * past that. Counts are small fixed numbers; overrides replace any field.
 */
export function analyticsPeriod(
  kind: Kind = "month",
  date: string = TODAY,
  overrides: Partial<AnalyticsPeriod> = {}
): AnalyticsPeriod {
  const [start, end] = periodBounds(kind, date)
  const granularity = kind === "year" ? "week" : "day"
  const trend: AnalyticsPeriod["trend"] = []
  let cursor = start
  while (cursor <= end) {
    trend.push({
      start: cursor,
      created: trend.length % 3,
      completed: trend.length % 2,
    })
    cursor =
      granularity === "day"
        ? addDays(cursor, 1)
        : periodBounds("week", addDays(cursor, 7))[0]
  }
  return {
    period: kind,
    start,
    end,
    timezone: "Europe/Kyiv",
    granularity,
    tasks: { created: 12, completed: 8, completion_rate: 0.5, overdue: 3 },
    trend,
    projects: [
      { project_id: 1, name: "Website", created: 5, completed: 3 },
      { project_id: null, name: null, created: 7, completed: 5 },
    ],
    time_allocation: [
      { project_id: 1, name: "Website", minutes: 150 },
      { project_id: null, name: null, minutes: 45 },
    ],
    habits: [
      {
        habit_id: 1,
        name: "Run",
        marks: 12,
        current_streak: 3,
        longest_streak: 9,
        streak_unit: "day",
      },
      {
        habit_id: 2,
        name: "Read",
        marks: 1,
        current_streak: 0,
        longest_streak: 1,
        streak_unit: "day",
      },
    ],
    ...overrides,
  }
}

/**
 * Stubs the analytics API: GET /analytics/period answers for the period in
 * its query (no date = TODAY) with `respond`, which defaults to
 * analyticsPeriod. Every query asked is recorded, as "period=month" or
 * "period=week&date=2026-11-30".
 */
export function stubAnalytics(
  respond: (kind: Kind, date: string) => Response | Promise<Response> = (
    kind,
    date
  ) => json(200, analyticsPeriod(kind, date)),
  extra: Record<string, Handler> = {}
) {
  const asked: string[] = []
  const fetchMock = stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/analytics/period": (request) => {
      const query = new URL(request.url).searchParams
      asked.push(query.toString())
      const kind = (query.get("period") ?? "month") as Kind
      return respond(kind, query.get("date") ?? TODAY)
    },
    ...extra,
  })
  return { asked, fetchMock }
}

export function renderAnalytics(search = "") {
  return renderApp(`/analytics${search}`, { token: "tok" })
}

/**
 * The page re-renders the whole app shell on every period change. Alone its
 * tests take well under a second each, but a full parallel run on a busy
 * machine slows them past the default 1 s for findBy* and 5 s per test (as
 * the calendar's do, see allowSlowCalendarRenders). Call this at the top of
 * an analytics test file; vitest isolates files, so the limits stay there.
 */
export function allowSlowAnalyticsRenders() {
  configure({ asyncUtilTimeout: 3000 })
  vi.setConfig({ testTimeout: 15_000 })
}
