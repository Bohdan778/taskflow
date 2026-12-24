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

export type TestDashboard = components["schemas"]["Dashboard"]

/** Two-step login on (#210): no reminder to turn it on (#404). */
export const mfaOn: components["schemas"]["MfaStatus"] = {
  available: true,
  enabled: true,
  enabled_at: "2026-12-01T10:00:00Z",
  backup_codes_left: 10,
  reminder: false,
}

/** The day the stubbed dashboards are for: Tuesday 8 Dec 2026 in Kyiv. */
export const TODAY = "2026-12-08"

/** An empty dashboard for TODAY in Europe/Kyiv, with the given blocks. */
export function dashboard(
  overrides: Partial<TestDashboard> = {}
): TestDashboard {
  return {
    date: TODAY,
    timezone: "Europe/Kyiv",
    today: { tasks: [], total: 0 },
    overdue: { tasks: [], total: 0 },
    upcoming: { tasks: [], total: 0 },
    events_today: [],
    upcoming_events: { events: [], total: 0 },
    board: [
      { status: "todo", total: 0, tasks: [] },
      { status: "in_progress", total: 0, tasks: [] },
      { status: "done", total: 0, tasks: [] },
    ],
    progress: { planned: 0, completed: 0 },
    ...overrides,
  }
}

/**
 * Stubs the dashboard's API: GET /dashboard answers with what `respond`
 * returns at call time (so a test can change it between loads). Every
 * request is recorded.
 */
export function stubDashboard(
  respond: () => TestDashboard | Response = () => dashboard(),
  extra: Record<string, Handler> = {}
) {
  const requests: Request[] = []
  const record =
    (handler: Handler): Handler =>
    (request) => {
      requests.push(request.clone())
      return handler(request)
    }
  const fetchMock = stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    // No reminder to turn on two-step login (#404) unless a test asks.
    "GET /api/v1/auth/mfa": () => json(200, mfaOn),
    "GET /api/v1/dashboard": record(() => {
      const body = respond()
      return body instanceof Response ? body : json(200, body)
    }),
    ...Object.fromEntries(
      Object.entries(extra).map(([key, handler]) => [key, record(handler)])
    ),
  })
  return { requests, fetchMock }
}

export function renderDashboard() {
  return renderApp("/", { token: "tok" })
}

/**
 * The dashboard renders the whole app shell; in a full parallel run on a busy
 * machine a file's first render can pass the default 1 s for findBy* (as the
 * board and calendar do, see allowSlowBoardRenders). Call this at the top of
 * a dashboard test file.
 */
export function allowSlowDashboardRenders() {
  configure({ asyncUtilTimeout: 3000 })
  vi.setConfig({ testTimeout: 15_000 })
}
