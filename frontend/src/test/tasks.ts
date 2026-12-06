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

export function renderTasks(search = "") {
  return renderApp(`/tasks${search}`, { token: "tok" })
}
