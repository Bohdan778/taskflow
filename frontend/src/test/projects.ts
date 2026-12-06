import type { components } from "@/lib/api"
import { json, renderApp, type Handler } from "@/test/render-app"
import { project, stubTasks } from "@/test/tasks"

type Project = components["schemas"]["ProjectRead"]
type Task = components["schemas"]["TaskRead"]

export type Write = { method: string; path: string; body: unknown }

/**
 * Stubs the projects API over lists it keeps up to date, as the server
 * would: POST adds a project, PATCH changes one, DELETE removes it and
 * leaves its tasks without a project. `refuse` answers a write instead.
 * Writes are recorded with their bodies.
 */
export function stubProjects(
  initial: Project[],
  options: {
    tasks?: Task[]
    refuse?: Partial<Record<"POST" | "PATCH" | "DELETE", Handler>>
    extra?: Record<string, Handler>
  } = {}
) {
  const projects = [...initial]
  const tasks = options.tasks ?? []
  const refuse = options.refuse ?? {}
  const writes: Write[] = []
  // Once stallReads() is called, reads of projects and tasks never answer.
  let stalled = false
  const never = () => new Promise<Response>(() => {})
  async function record(request: Request) {
    const text = await request.clone().text()
    writes.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body: text ? JSON.parse(text) : undefined,
    })
  }
  const extra: Record<string, Handler> = {
    "GET /api/v1/projects": () => (stalled ? never() : json(200, projects)),
    "GET /api/v1/tasks": () => (stalled ? never() : json(200, tasks)),
    "POST /api/v1/projects": async (request) => {
      await record(request)
      if (refuse.POST) return refuse.POST(request)
      const body = (await request.json()) as Partial<Project>
      const created = project({
        id: 100 + projects.length,
        description: null,
        color: null,
        ...body,
      })
      projects.push(created)
      return json(201, created)
    },
  }
  for (const { id } of initial) {
    const path = `/api/v1/projects/${id}`
    const index = () => projects.findIndex((p) => p.id === id)
    const notFound = () =>
      json(404, {
        error: {
          code: "not_found",
          message: "Project not found",
          details: null,
        },
      })
    extra[`GET ${path}`] = () =>
      stalled
        ? never()
        : index() < 0
          ? notFound()
          : json(200, projects[index()])
    extra[`PATCH ${path}`] = async (request) => {
      await record(request)
      if (refuse.PATCH) return refuse.PATCH(request)
      if (index() < 0) return notFound()
      const body = (await request.json()) as Partial<Project>
      projects[index()] = { ...projects[index()], ...body }
      return json(200, projects[index()])
    }
    extra[`DELETE ${path}`] = async (request) => {
      await record(request)
      if (refuse.DELETE) return refuse.DELETE(request)
      if (index() < 0) return notFound()
      projects.splice(index(), 1)
      for (const item of tasks) {
        if (item.project_id === id) item.project_id = null
      }
      return new Response(null, { status: 204 })
    }
  }
  const stub = stubTasks(tasks, { extra: { ...extra, ...options.extra } })
  return {
    ...stub,
    projects,
    tasks,
    writes,
    /** How many GET requests went to a path so far, e.g. "/api/v1/projects". */
    loads(path: string) {
      return stub.requests.filter(
        (request) =>
          request.method === "GET" && new URL(request.url).pathname === path
      ).length
    },
    /**
     * From now on GET of projects and tasks never answers, as on a slow
     * or lost network: what a write shows must not wait for a reload.
     */
    stallReads() {
      stalled = true
    },
  }
}

export function renderProjects(path = "/projects") {
  return renderApp(path, { token: "tok" })
}
