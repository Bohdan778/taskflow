import { configure } from "@testing-library/react"
import { vi } from "vitest"

import type { components } from "@/lib/api"
import { kyivSettings } from "@/test/calendar"
import {
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

type Task = components["schemas"]["TaskRead"]
type Project = components["schemas"]["ProjectRead"]

export function project(overrides: Partial<Project> = {}): Project {
  return {
    id: 1,
    name: "Work",
    description: null,
    color: null,
    status: "active",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    ...overrides,
  }
}

let nextId = 1000

/** A task as GET /tasks returns it; ids count up unless given. */
export function task(overrides: Partial<Task> = {}): Task {
  const id = overrides.id ?? nextId++
  return {
    id,
    title: `Task ${id}`,
    description: null,
    start_at: null,
    due_at: null,
    estimated_duration: null,
    position: `${id}.0000000000`,
    priority: 3,
    status: "todo",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    completed_at: null,
    category: null,
    project_id: null,
    ...overrides,
  }
}

/**
 * Stubs the Tasks page's API. GET /tasks answers with the tasks (read at
 * call time, so a test can change the array) in the given order; every
 * request is recorded.
 */
export function stubTasks(
  tasks: Task[],
  options: { projects?: Project[]; extra?: Record<string, Handler> } = {}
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
    "GET /api/v1/users/me/settings": () => json(200, kyivSettings),
    "GET /api/v1/tasks": record(() => json(200, tasks)),
    "GET /api/v1/projects": () => json(200, options.projects ?? []),
    ...Object.fromEntries(
      Object.entries(options.extra ?? {}).map(([key, handler]) => [
        key,
        record(handler),
      ])
    ),
  })
  return { requests, fetchMock }
}

/**
 * The board renders in a few hundred ms, but in a full parallel run the
 * file's first test waited up to 1.6 s for it, past the default 1 s for
 * findBy*, and failed now and then. A warm-up render (as in #98) did not
 * help: early in the run every worker is busy, not only this file's code
 * cold. findBy* still returns as soon as the board is there.
 *
 * The default 5 s per test is not enough either (#150): a file's first test
 * renders the board, opens a dialog and types into it while every worker is
 * busy. The New project test takes 0.8 s alone, but with the whole suite in
 * 6 workers on one core it took 5.5 s and timed out, as did the first test
 * of project-actions (5.7 s). Under that load, harsher than a real full
 * run, the next limit to give is the 3 s for findBy*: project-actions then
 * missed its first render. A test that times out keeps typing into the
 * next one, which then fails too. So a test gets 15 s, as on the calendar
 * and as the task details tests had on their own before: the slowest took
 * 1.4 s alone and 5.2-6.9 s in full parallel runs on a busy machine.
 * Call this at the top of a test file that renders the board or the
 * projects (vitest isolates files).
 */
export function allowSlowBoardRenders() {
  configure({ asyncUtilTimeout: 3000 })
  vi.setConfig({ testTimeout: 15_000 })
}

export function renderTasks(search = "") {
  return renderApp(`/tasks${search}`, { token: "tok" })
}

type Box = { left: number; top: number; width: number; height: number }

function domRect({ left, top, width, height }: Box): DOMRect {
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  }
}

/**
 * Gives the board a layout in jsdom, which has none, so dnd-kit's keyboard
 * drag works in tests: columns 400 px apart, cards 100 px apart in them.
 * Call it before rendering; vi.restoreAllMocks() undoes it.
 */
export function stubBoardGeometry() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const columns = [...document.querySelectorAll("section[aria-labelledby]")]
      const column = this.closest("section[aria-labelledby]")
      if (!column) return domRect({ left: 0, top: 0, width: 0, height: 0 })
      const left = columns.indexOf(column) * 400
      const card = this.closest("li")
      if (!card || !column.contains(card) || this === column) {
        return domRect({ left, top: 0, width: 380, height: 1000 })
      }
      const index = [...column.querySelectorAll("li")].indexOf(card)
      return domRect({
        left: left + 12,
        top: 50 + index * 100,
        width: 356,
        height: 90,
      })
    }
  )
  // dnd-kit scrolls the dragged card into view; jsdom has no scrolling.
  Element.prototype.scrollIntoView ??= () => {}
}
