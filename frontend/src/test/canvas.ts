import type { components } from "@/lib/api"
import { apiError, json, renderApp, type Handler } from "@/test/render-app"
import { stubTasks } from "@/test/tasks"

type Canvas = components["schemas"]["CanvasRead"]

export type Write = { method: string; path: string; body: unknown }

/** A canvas as GET /canvases lists it. */
export function canvas(overrides: Partial<Canvas> = {}): Canvas {
  return {
    id: 1,
    name: "Launch",
    description: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    items_count: 0,
    preview: [],
    ...overrides,
  }
}

const notFound = () => apiError(404, "not_found", "Canvas not found")

/**
 * Stubs the canvases API over a list it keeps up to date, as the server
 * would: POST adds a canvas, PATCH changes one, duplicate copies one as
 * "<name> (copy)", DELETE removes it; each write makes the canvas the last
 * changed. Canvases made in the test get handlers too. `refuse` answers a write instead ("POST", "PATCH", "DELETE",
 * "DUPLICATE"); `list` answers GET /canvases instead. Writes are recorded
 * with their bodies.
 */
export function stubCanvases(
  initial: Canvas[],
  options: {
    refuse?: Partial<Record<"POST" | "PATCH" | "DELETE" | "DUPLICATE", Handler>>
    list?: Handler
  } = {}
) {
  const canvases = [...initial]
  const refuse = options.refuse ?? {}
  const writes: Write[] = []
  let nextId = 100
  let clock = Date.now()
  const touch = () => new Date((clock += 1000)).toISOString()
  async function record(request: Request) {
    const text = await request.clone().text()
    writes.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body: text ? JSON.parse(text) : undefined,
    })
  }
  const sorted = () =>
    [...canvases].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  const extra: Record<string, Handler> = {
    "GET /api/v1/canvases": (request) =>
      options.list ? options.list(request) : json(200, sorted()),
    "POST /api/v1/canvases": async (request) => {
      await record(request)
      if (refuse.POST) return refuse.POST(request)
      const body = (await request.json()) as Partial<Canvas>
      const created = canvas({
        id: nextId++,
        ...body,
        created_at: touch(),
        updated_at: touch(),
      })
      canvases.push(created)
      return json(201, created)
    },
  }
  // stubApi matches exact paths, and takes its handlers once: the ids that
  // POST and duplicate hand out (from 100) get theirs up front too.
  const ids = [
    ...initial.map((c) => c.id),
    ...Array.from({ length: 20 }, (_, i) => 100 + i),
  ]
  for (const id of ids) {
    const path = `/api/v1/canvases/${id}`
    const index = () => canvases.findIndex((c) => c.id === id)
    extra[`PATCH ${path}`] = async (request) => {
      await record(request)
      if (refuse.PATCH) return refuse.PATCH(request)
      if (index() < 0) return notFound()
      const body = (await request.json()) as Partial<Canvas>
      canvases[index()] = { ...canvases[index()], ...body, updated_at: touch() }
      return json(200, canvases[index()])
    }
    extra[`POST ${path}/duplicate`] = async (request) => {
      await record(request)
      if (refuse.DUPLICATE) return refuse.DUPLICATE(request)
      if (index() < 0) return notFound()
      const source = canvases[index()]
      const copy = {
        ...source,
        id: nextId++,
        name: `${source.name} (copy)`,
        created_at: touch(),
        updated_at: touch(),
      }
      canvases.push(copy)
      return json(201, copy)
    }
    extra[`DELETE ${path}`] = async (request) => {
      await record(request)
      if (refuse.DELETE) return refuse.DELETE(request)
      if (index() < 0) return notFound()
      canvases.splice(index(), 1)
      return new Response(null, { status: 204 })
    }
  }
  const stub = stubTasks([], { extra })
  return { ...stub, canvases, writes }
}

export function renderCanvases() {
  return renderApp("/canvas", { token: "tok" })
}

type CanvasDetail = components["schemas"]["CanvasDetail"]
type CanvasItem = components["schemas"]["CanvasItemRead"]
type CanvasChanges = components["schemas"]["CanvasChanges"]
type Task = components["schemas"]["TaskRead"]
type Project = components["schemas"]["ProjectRead"]

/** A task card on a canvas, as GET /canvases/{id} returns it. */
export function canvasItem(
  id: number,
  taskId: number,
  overrides: Partial<CanvasItem> = {}
): CanvasItem {
  return {
    id,
    client_id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    kind: "task",
    task_id: taskId,
    project_id: null,
    parent_id: null,
    x: id * 300,
    y: 40,
    width: 240,
    height: 112,
    z: id,
    data: {},
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
    ...overrides,
  }
}

/**
 * Stubs the editor's API for canvas `id`: GET /canvases/{id} answers with
 * the items (read at call time, so a test can change them) and the tasks of
 * their cards; POST .../changes applies a batch to the items as the server
 * would, unless `changes` answers instead. GET /tasks (the board) answers
 * with `tasks`; PATCH /tasks/{id}/status changes one. Batches are recorded.
 */
export function stubCanvasEditor(
  id: number,
  {
    items,
    tasks,
    projects = [],
    changes,
  }: {
    items: CanvasItem[]
    tasks: Task[]
    projects?: Project[]
    changes?: Handler
  }
) {
  const batches: CanvasChanges[] = []
  let nextId = 500
  const detail = (): CanvasDetail => ({
    canvas: {
      id,
      name: "Launch",
      description: null,
      created_at: "2026-12-20T10:00:00Z",
      updated_at: "2026-12-20T10:00:00Z",
    },
    items: [...items],
    connectors: [],
    tasks: tasks.filter((t) => items.some((i) => i.task_id === t.id)),
  })
  const extra: Record<string, Handler> = {
    // A canvas the server does not know (or no longer has).
    "GET /api/v1/canvases/404": () => notFound(),
    [`GET /api/v1/canvases/${id}`]: () => json(200, detail()),
    [`POST /api/v1/canvases/${id}/changes`]: async (request) => {
      const body = (await request.clone().json()) as CanvasChanges
      batches.push(body)
      if (changes) return changes(request)
      const { create = [], update = [], delete: del = [] } = body.items ?? {}
      for (const gone of del) {
        const at = items.findIndex((i) => i.id === gone)
        if (at >= 0) items.splice(at, 1)
      }
      const saved: CanvasItem[] = []
      const ids: Record<string, number> = {}
      for (const c of create) {
        const made = canvasItem(nextId++, c.task_id, { ...c, data: {} })
        items.push(made)
        saved.push(made)
        ids[c.client_id] = made.id
      }
      for (const u of update) {
        const at = items.findIndex((i) => i.id === u.id)
        if (at < 0) continue
        items[at] = { ...items[at], ...u, data: items[at].data }
        saved.push(items[at])
      }
      return json(200, { items: saved, ids, skipped: [] })
    },
  }
  for (const task of tasks) {
    extra[`GET /api/v1/tasks/${task.id}`] = () => json(200, task)
    extra[`PATCH /api/v1/tasks/${task.id}/status`] = async (request) => {
      const { status } = (await request.json()) as { status: Task["status"] }
      Object.assign(task, {
        status,
        updated_at: new Date().toISOString(),
      })
      return json(200, task)
    }
  }
  const stub = stubTasks(tasks, { projects, extra })
  return { ...stub, batches, items }
}

export function renderCanvasEditor(path = "/canvas/3") {
  return renderApp(path, { token: "tok" })
}
