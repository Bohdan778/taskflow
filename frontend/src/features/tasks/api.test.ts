import { afterEach, describe, expect, it, vi } from "vitest"

import { listAllTasks, TASKS_PAGE } from "@/features/tasks/api"
import { stubApi } from "@/test/render-app"
import { task } from "@/test/tasks"

afterEach(() => {
  vi.unstubAllGlobals()
})

type Task = ReturnType<typeof task>

/** GET /tasks over `tasks`, a page at a time, as the server pages (#329). */
function serve(tasks: Task[], { total = true } = {}) {
  return stubApi({
    "GET /api/v1/tasks": (request) => {
      const params = new URL(request.url).searchParams
      const limit = Number(params.get("limit"))
      const offset = Number(params.get("offset"))
      return new Response(JSON.stringify(tasks.slice(offset, offset + limit)), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          ...(total ? { "X-Total-Count": String(tasks.length) } : {}),
        },
      })
    },
  })
}

function queries(fetchMock: ReturnType<typeof stubApi>) {
  return fetchMock.mock.calls.map(([request]) => {
    const params = new URL((request as Request).url).searchParams
    return [params.get("limit"), params.get("offset")]
  })
}

describe("listAllTasks", () => {
  it("reads one page when the tasks fit in it", async () => {
    const tasks = [task(), task()]
    const fetchMock = serve(tasks)

    expect(await listAllTasks({ sort: "position" })).toEqual(tasks)
    expect(queries(fetchMock)).toEqual([[String(TASKS_PAGE), "0"]])
  })

  it("reads every page until the total", async () => {
    const tasks = Array.from({ length: TASKS_PAGE * 2 + 1 }, () => task())
    const fetchMock = serve(tasks)

    const all = await listAllTasks({ status: ["archived"] })

    expect(all.map((t) => t.id)).toEqual(tasks.map((t) => t.id))
    expect(queries(fetchMock).map(([, offset]) => offset)).toEqual([
      "0",
      String(TASKS_PAGE),
      String(TASKS_PAGE * 2),
    ])
    const params = new URL((fetchMock.mock.calls[0][0] as Request).url)
      .searchParams
    expect(params.getAll("status")).toEqual(["archived"])
  })

  it("stops at a full last page when the total says so", async () => {
    const fetchMock = serve(Array.from({ length: TASKS_PAGE }, () => task()))

    expect(await listAllTasks({})).toHaveLength(TASKS_PAGE)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("without a total, stops at a short page", async () => {
    const fetchMock = serve(
      Array.from({ length: TASKS_PAGE + 3 }, () => task()),
      { total: false }
    )

    expect(await listAllTasks({})).toHaveLength(TASKS_PAGE + 3)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("keeps a task that shifts into the next page once", async () => {
    const tasks = Array.from({ length: TASKS_PAGE + 1 }, () => task())
    let calls = 0
    stubApi({
      "GET /api/v1/tasks": (request) => {
        const offset = Number(new URL(request.url).searchParams.get("offset"))
        // A task created at the top between the two pages pushes the
        // first page's last task into the second.
        const now = calls++ === 0 ? tasks : [task(), ...tasks]
        return new Response(
          JSON.stringify(now.slice(offset, offset + TASKS_PAGE)),
          {
            status: 200,
            headers: { "X-Total-Count": String(now.length) },
          }
        )
      },
    })

    const ids = (await listAllTasks({})).map((t) => t.id)

    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(expect.arrayContaining(tasks.map((t) => t.id)))
  })

  it("may miss a task when one is deleted between pages; the next read has it", async () => {
    let tasks = Array.from({ length: TASKS_PAGE + 1 }, () => task())
    const last = tasks[TASKS_PAGE]
    let calls = 0
    stubApi({
      "GET /api/v1/tasks": (request) => {
        const params = new URL(request.url).searchParams
        const offset = Number(params.get("offset"))
        // The first task is deleted after the first page was read: the
        // last one moves up into the page already read.
        if (calls++ === 1) tasks = tasks.slice(1)
        return new Response(
          JSON.stringify(tasks.slice(offset, offset + TASKS_PAGE)),
          {
            status: 200,
            headers: { "X-Total-Count": String(tasks.length) },
          }
        )
      },
    })

    const first = (await listAllTasks({})).map((t) => t.id)
    expect(new Set(first).size).toBe(first.length)
    expect(first).not.toContain(last.id)

    const again = (await listAllTasks({})).map((t) => t.id)
    expect(again).toEqual(tasks.map((t) => t.id))
    expect(again).toContain(last.id)
  })
})
