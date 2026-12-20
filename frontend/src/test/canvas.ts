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
