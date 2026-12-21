import type { components } from "@/lib/api"
import { apiError, json, renderApp, type Handler } from "@/test/render-app"
import { stubTasks, task as makeTask } from "@/test/tasks"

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
type CanvasConnector = components["schemas"]["CanvasConnectorRead"]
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

/** A section on a canvas, as GET /canvases/{id} returns it. */
export function canvasSection(
  id: number,
  name: string,
  overrides: Partial<CanvasItem> = {}
): CanvasItem {
  return canvasItem(id, 0, {
    kind: "section",
    task_id: null,
    x: 0,
    y: 0,
    width: 800,
    height: 400,
    z: 0,
    data: { name, collapsed: false },
    ...overrides,
  })
}

/** A line between two items, as GET /canvases/{id} returns it (#221). */
export function canvasConnector(
  id: number,
  sourceId: number,
  targetId: number,
  data: Partial<CanvasConnector["data"]> = {}
): CanvasConnector {
  return {
    id,
    client_id: `00000000-0000-4000-9000-${String(id).padStart(12, "0")}`,
    source_id: sourceId,
    target_id: targetId,
    data: {
      arrows: "end",
      line: "solid",
      color: "default",
      label: "",
      source_side: null,
      target_side: null,
      ...data,
    },
  }
}

/**
 * Stubs the editor's API for canvas `id`: GET /canvases/{id} answers with
 * the items (read at call time, so a test can change them) and the tasks of
 * their cards; POST .../changes applies a batch to the items as the server
 * would, unless `changes` answers instead. GET /tasks (the board) answers
 * with `tasks`; PATCH /tasks/{id}/status changes one, and PATCH /tasks/{id}
 * its project (#219), unless `taskPatch` answers instead. POST /tasks
 * (Quick Create, #220) adds a task to `tasks`, from id 900, unless
 * `taskCreate` answers instead; `board` answers GET /tasks instead of the
 * list (a slow reload, say), and `projectList` GET /projects. DELETE
 * /tasks/{id} removes a task and its cards, unless `taskDelete` answers
 * instead. Batches, task patches and the bodies of
 * created tasks are recorded. `connectors` (#221) are the canvas's lines,
 * kept up to date by the batches as the server would.
 */
export function stubCanvasEditor(
  id: number,
  {
    items,
    connectors = [],
    tasks,
    projects = [],
    changes,
    taskPatch,
    taskCreate,
    board,
    projectList,
    taskDelete,
  }: {
    items: CanvasItem[]
    connectors?: CanvasConnector[]
    tasks: Task[]
    projects?: Project[]
    changes?: Handler
    taskPatch?: (taskId: number, body: Partial<Task>) => Response | undefined
    taskCreate?: (
      body: Partial<Task>
    ) => Response | Promise<Response> | undefined
    board?: (tasks: Task[]) => Response | Promise<Response>
    projectList?: Handler
    taskDelete?: (taskId: number) => Response | undefined
  }
) {
  const batches: CanvasChanges[] = []
  const taskPatches: { taskId: number; body: Partial<Task> }[] = []
  const taskCreates: Partial<Task>[] = []
  const taskDeletes: number[] = []
  let nextTaskId = 900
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
    connectors: [...connectors],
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
      // Parents are found once every create has an id, as the server does.
      const parentOf = (p: { parent_client_id?: string | null }) =>
        items.find((i) => i.client_id === p.parent_client_id)?.id ?? null
      const placed: [CanvasItem, { parent_client_id?: string | null }][] = []
      for (const { parent_client_id, ...c } of create) {
        const made =
          c.kind === "task"
            ? canvasItem(nextId++, c.task_id, {
                ...c,
                parent_id: null,
                data: {},
              })
            : canvasItem(nextId++, 0, {
                ...c,
                parent_id: null,
                task_id: null,
                data: c.data,
              })
        items.push(made)
        saved.push(made)
        ids[c.client_id] = made.id
        placed.push([made, { parent_client_id }])
      }
      for (const { parent_client_id, ...u } of update) {
        const at = items.findIndex((i) => i.id === u.id)
        if (at < 0) continue
        items[at] = {
          ...items[at],
          ...u,
          parent_id: items[at].parent_id,
          data: u.data ?? items[at].data,
        }
        saved.push(items[at])
        if (parent_client_id !== undefined) {
          placed.push([items[at], { parent_client_id }])
        }
      }
      for (const [item, p] of placed) item.parent_id = parentOf(p)
      // Lines go with their items, then the batch's own (as the server).
      const alive = new Set(items.map((i) => i.id))
      for (let at = connectors.length - 1; at >= 0; at--) {
        const c = connectors[at]
        if (!alive.has(c.source_id) || !alive.has(c.target_id)) {
          connectors.splice(at, 1)
        }
      }
      const lines = body.connectors ?? {}
      for (const gone of lines.delete ?? []) {
        const at = connectors.findIndex((c) => c.id === gone)
        if (at >= 0) connectors.splice(at, 1)
      }
      const savedLines: CanvasConnector[] = []
      const lineIds: Record<string, number> = {}
      const dropped: string[] = []
      const endOf = (clientId?: string | null, itemId?: number | null) =>
        items.find((i) =>
          clientId ? i.client_id === clientId : i.id === itemId
        )?.id
      for (const c of lines.create ?? []) {
        const source = endOf(c.source_client_id, c.source_id)
        const target = endOf(c.target_client_id, c.target_id)
        if (source === undefined || target === undefined) {
          dropped.push(c.client_id)
          continue
        }
        const made = {
          ...canvasConnector(nextId++, source, target, c.data ?? {}),
          client_id: c.client_id,
        }
        connectors.push(made)
        savedLines.push(made)
        lineIds[c.client_id] = made.id
      }
      const skippedLines: number[] = []
      for (const u of lines.update ?? []) {
        const at = connectors.findIndex((c) => c.id === u.id)
        if (at < 0) {
          skippedLines.push(u.id)
          continue
        }
        connectors[at] = { ...connectors[at], data: u.data }
        savedLines.push(connectors[at])
      }
      return json(200, {
        items: saved,
        ids,
        skipped: [],
        connectors: savedLines,
        connector_ids: lineIds,
        skipped_connectors: skippedLines,
        dropped_connectors: dropped,
      })
    },
  }
  if (board) extra["GET /api/v1/tasks"] = () => board(tasks)
  if (projectList) extra["GET /api/v1/projects"] = projectList
  extra["POST /api/v1/tasks"] = async (request) => {
    const body = (await request.json()) as Partial<Task>
    taskCreates.push(body)
    const refused = taskCreate?.(body)
    if (refused) return refused
    const made = makeTask({
      ...body,
      id: nextTaskId++,
      status: "todo",
      project_id: body.project_id ?? null,
    })
    tasks.push(made)
    return json(201, made)
  }
  // The tasks given, and those POST /tasks makes (from 900): stubApi takes
  // its handlers once, so the new ids get theirs up front. Each handler
  // finds its task when called.
  const ids = [
    ...tasks.map((t) => t.id),
    ...Array.from({ length: 10 }, (_, i) => 900 + i),
  ]
  for (const id of ids) {
    const find = () => tasks.find((t) => t.id === id)
    const missing = () => apiError(404, "not_found", "Task not found")
    extra[`GET /api/v1/tasks/${id}`] = () => {
      const task = find()
      return task ? json(200, task) : missing()
    }
    extra[`PATCH /api/v1/tasks/${id}`] = async (request) => {
      const body = (await request.json()) as Partial<Task>
      taskPatches.push({ taskId: id, body })
      const refused = taskPatch?.(id, body)
      if (refused) return refused
      const task = find()
      if (!task) return missing()
      Object.assign(task, body, { updated_at: new Date().toISOString() })
      return json(200, task)
    }
    extra[`PATCH /api/v1/tasks/${id}/status`] = async (request) => {
      const { status } = (await request.json()) as { status: Task["status"] }
      const task = find()
      if (!task) return missing()
      Object.assign(task, {
        status,
        updated_at: new Date().toISOString(),
      })
      return json(200, task)
    }
    extra[`DELETE /api/v1/tasks/${id}`] = () => {
      taskDeletes.push(id)
      const refused = taskDelete?.(id)
      if (refused) return refused
      const at = tasks.findIndex((t) => t.id === id)
      if (at >= 0) tasks.splice(at, 1)
      // The server takes the task's cards off its canvases.
      for (let k = items.length - 1; k >= 0; k--) {
        if (items[k].task_id === id) items.splice(k, 1)
      }
      return new Response(null, { status: 204 })
    }
  }
  const stub = stubTasks(tasks, { projects, extra })
  return {
    ...stub,
    batches,
    items,
    connectors,
    taskPatches,
    taskCreates,
    taskDeletes,
    tasks,
  }
}

export function renderCanvasEditor(path = "/canvas/3") {
  return renderApp(path, { token: "tok" })
}
