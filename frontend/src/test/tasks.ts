import type { components } from "@/lib/api"

type Task = components["schemas"]["TaskRead"]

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
