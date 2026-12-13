import { vi } from "vitest"

import type { components } from "@/lib/api"
import { kyivSettings } from "@/test/calendar"
import { domRect } from "@/test/tasks"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

type Habit = components["schemas"]["HabitWithLogs"]

/**
 * A habit as GET /habits returns it, marked once on each of `days` and
 * `counts[day]` times on the days `counts` gives.
 */
export function habit(
  overrides: Partial<Omit<Habit, "logs">> & {
    days?: string[]
    counts?: Record<string, number>
  } = {}
): Habit {
  const { days = [], counts = {}, ...rest } = overrides
  const id = rest.id ?? 1
  const marks: [string, number][] = [
    ...days.map((day): [string, number] => [day, 1]),
    ...Object.entries(counts),
  ].sort(([a], [b]) => a.localeCompare(b))
  const target = rest.target ?? 1
  const today = marks.find(([day]) => day === "2026-12-09")?.[1] ?? 0
  return {
    id,
    name: "Read",
    description: null,
    color: null,
    icon: null,
    frequency_type: "daily",
    frequency_value: null,
    time_of_day: "anytime",
    target,
    sort_order: id,
    archived_at: null,
    created_at: "2026-11-01T10:00:00Z",
    logs: marks.map(([log_date, count], index) => ({
      id: id * 100 + index,
      log_date,
      count,
    })),
    current_streak: 0,
    longest_streak: 0,
    streak_unit: "day",
    // The tests' today (see habits-page.test.tsx); the stub does not
    // recount it after a mark.
    day: {
      date: "2026-12-09",
      scheduled: true,
      count: today,
      done: today >= target,
      week_done: 0,
      week_target: 7,
    },
    ...rest,
  }
}

export type Streaks = { current: number; longest: number }

/**
 * Stubs the habits API over a list it keeps up to date, as the server would.
 * The list gives the streaks `streaks` says (the server computes them, not
 * the page), read at call time so a test can change them before a write;
 * there is no /stats: the page needs no request per habit (#178). `override`
 * answers a request ("POST /api/v1/habits/1/logs") instead of the stub.
 * Writes are recorded as "METHOD path?query", with the body of a create, an
 * edit or an order; archived habits are listed only with `?archived=true`;
 * `requests()` lists every request, those with no handler too.
 */
export function stubHabits(
  initial: Habit[],
  options: {
    streaks?: Record<number, Streaks>
    /** Each habit's [done_30d, due_30d] on History; [0, 0] if not given. */
    rates?: Record<number, [number, number]>
    override?: Record<string, Handler>
  } = {}
) {
  const habits = structuredClone(initial)
  const streaks = options.streaks ?? {}
  const writes: string[] = []
  const bodies: unknown[] = []
  let nextLog = 5000

  const handlers: Record<string, Handler> = {
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/users/me/settings": () => json(200, kyivSettings),
    "GET /api/v1/habits": (request) => {
      const archived =
        new URL(request.url).searchParams.get("archived") === "true"
      return json(
        200,
        habits
          .filter((item) => (item.archived_at !== null) === archived)
          .map((item) => {
            const given = streaks[item.id]
            return given
              ? {
                  ...item,
                  current_streak: given.current,
                  longest_streak: given.longest,
                }
              : item
          })
      )
    },
    // As the server: the habits in the list, their marks over 20 weeks up
    // to the tests' today, Wednesday 9 December.
    "GET /api/v1/habits/history": () => {
      const [start, end] = ["2026-07-27", "2026-12-09"]
      return json(200, {
        start,
        end,
        habits: habits
          .filter((item) => item.archived_at === null)
          .map((item) => {
            const [done, due] = options.rates?.[item.id] ?? [0, 0]
            return {
              habit_id: item.id,
              days: item.logs
                .filter((log) => log.log_date >= start && log.log_date <= end)
                .map((log) => ({ date: log.log_date, count: log.count })),
              done_30d: done,
              due_30d: due,
            }
          }),
      })
    },
    // As the server: the active habits, each once, else 409.
    "PUT /api/v1/habits/order": async (request) => {
      const { ids } = (await request.json()) as { ids: number[] }
      bodies.push({ ids })
      const active = habits.filter((item) => item.archived_at === null)
      const same =
        ids.length === active.length &&
        active.every((item) => ids.includes(item.id))
      if (!same) {
        return apiError(409, "habit_order_stale", "The habits have changed")
      }
      const archived = habits.filter((item) => item.archived_at !== null)
      const ordered = ids.map((id) => active.find((item) => item.id === id)!)
      habits.splice(0, habits.length, ...ordered, ...archived)
      return new Response(null, { status: 204 })
    },
    "POST /api/v1/habits": async (request) => {
      const body = (await request.json()) as { name: string }
      bodies.push(body)
      const created = habit({ id: 100 + habits.length, ...body })
      habits.push(created)
      return json(201, created)
    },
  }

  for (const { id } of initial) {
    const base = `/api/v1/habits/${id}`
    const find = () => habits.find((item) => item.id === id)
    const gone = () => apiError(404, "habit_not_found", "Habit not found")
    const day = (request: Request) =>
      new URL(request.url).searchParams.get("log_date")!
    // As the server: one more mark up to the target (#263), else 409.
    handlers[`POST ${base}/logs`] = (request) => {
      const found = find()
      if (!found) return gone()
      const log = found.logs.find((item) => item.log_date === day(request))
      if (!log) {
        const added = { id: nextLog++, log_date: day(request), count: 1 }
        found.logs.push(added)
        return json(201, added)
      }
      if (log.count >= found.target) {
        return apiError(409, "conflict", "Already logged for this date")
      }
      log.count += 1
      return json(201, log)
    }
    // One mark less; the day goes with its last one.
    handlers[`DELETE ${base}/logs`] = (request) => {
      const found = find()
      if (!found) return gone()
      const log = found.logs.find((item) => item.log_date === day(request))
      if (log && log.count > 1) log.count -= 1
      else found.logs = found.logs.filter((item) => item !== log)
      return new Response(null, { status: 204 })
    }
    handlers[`PATCH ${base}`] = async (request) => {
      const found = find()
      if (!found) return gone()
      const { archived, ...body } = (await request.json()) as Partial<Habit> & {
        archived?: boolean
      }
      bodies.push(archived === undefined ? body : { archived, ...body })
      Object.assign(found, body)
      if (archived === true && found.archived_at === null) {
        found.archived_at = "2026-12-08T22:30:00Z"
      }
      if (archived === false && found.archived_at !== null) {
        // Restored last, as the server puts it.
        found.archived_at = null
        habits.splice(habits.indexOf(found), 1)
        habits.push(found)
      }
      return json(200, found)
    }
    handlers[`DELETE ${base}`] = () => {
      const index = habits.findIndex((item) => item.id === id)
      if (index < 0) return gone()
      habits.splice(index, 1)
      return new Response(null, { status: 204 })
    }
  }

  Object.assign(handlers, options.override)
  for (const [key, handler] of Object.entries(handlers)) {
    if (key.startsWith("GET ")) continue
    handlers[key] = (request) => {
      const url = new URL(request.url)
      writes.push(`${request.method} ${url.pathname}${url.search}`)
      return handler(request)
    }
  }
  const fetchMock = stubApi(handlers)
  /** Every request sent so far, stubbed or not, as "METHOD path". */
  const requests = () =>
    fetchMock.mock.calls.map(([request]) => {
      return `${request.method} ${new URL(request.url).pathname}`
    })
  return { habits, writes, bodies, requests }
}

export function renderHabits(search = "") {
  return renderApp(`/habits${search}`, { token: "tok" })
}

/**
 * Gives Week's rows a layout in jsdom, which has none, so dnd-kit's
 * keyboard drag works in tests: rows 50 px apart, 40 px tall. Call it
 * before rendering; vi.restoreAllMocks() undoes it.
 */
export function stubRowGeometry() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const row = this.closest("tr[data-habit]")
      if (!row) return domRect({ left: 0, top: 0, width: 0, height: 0 })
      const rows = [...document.querySelectorAll("tr[data-habit]")]
      return domRect({
        left: 0,
        top: rows.indexOf(row) * 50,
        width: 600,
        height: 40,
      })
    }
  )
  // dnd-kit scrolls the dragged row into view; jsdom has no scrolling.
  Element.prototype.scrollIntoView ??= () => {}
}
