import { QueryClient } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  canvasKey,
  type CanvasChanges,
  type CanvasDetail,
} from "@/features/canvas/api"
import { CanvasSaver } from "@/features/canvas/saver"
import {
  addCard,
  addSection,
  changeCards,
  changeItems,
  removeCards,
  type ServerItem,
} from "@/features/canvas/sync"
import { ApiError, NetworkError } from "@/lib/api"

function item(id: number, taskId: number, clientId = `c-${id}`): ServerItem {
  return {
    id,
    client_id: clientId,
    kind: "task",
    task_id: taskId,
    project_id: null,
    parent_id: null,
    x: 0,
    y: 0,
    width: 240,
    height: 112,
    z: 0,
    data: {},
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
  }
}

function detail(items: ServerItem[]): CanvasDetail {
  return {
    canvas: {
      id: 3,
      name: "Launch",
      description: null,
      created_at: "2026-12-20T10:00:00Z",
      updated_at: "2026-12-20T10:00:00Z",
    },
    items,
    connectors: [],
    tasks: [],
  }
}

/**
 * Gives the canvas's query a loader, as the editor's useCanvas does, that
 * answers with these items from now on.
 */
async function loadsAs(items: ServerItem[]) {
  let first = true
  await queryClient.fetchQuery({
    queryKey: canvasKey(3),
    queryFn: async () => {
      const answer = first ? [item(1, 7)] : items
      first = false
      return detail(answer)
    },
  })
}

const geometry = { x: 10, y: 20, width: 240, height: 112, z: 1 }

let queryClient: QueryClient

beforeEach(() => {
  vi.useFakeTimers()
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  queryClient.setQueryData(canvasKey(3), detail([item(1, 7)]))
})

afterEach(() => {
  vi.useRealTimers()
  queryClient.clear()
})

/** A server that saves every batch, as the API does. */
function savingServer() {
  let nextId = 50
  return vi.fn(async (_id: number, body: CanvasChanges) => {
    const created = (body.items?.create ?? []).map((c) =>
      item(nextId++, c.kind === "task" ? c.task_id : 0, c.client_id)
    )
    const updated = (body.items?.update ?? []).map((u) => ({
      ...item(u.id, 7),
      ...u,
    }))
    return {
      items: [...created, ...updated],
      ids: Object.fromEntries(created.map((c) => [c.client_id, c.id])),
      skipped: [],
    }
  })
}

describe("CanvasSaver", () => {
  it("sends the changes of one burst in one batch, 500 ms after the last", async () => {
    const send = savingServer()
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(400)
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { y: 6 } }]))
    expect(saver.getSnapshot().status).toBe("saving")
    await vi.advanceTimersByTimeAsync(499)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(3, {
      items: { update: [{ id: 1, x: 5, y: 6 }] },
    })
    expect(saver.getSnapshot()).toMatchObject({ status: "saved" })
    expect(saver.getSnapshot().overlay.size).toBe(0)
    const saved = queryClient.getQueryData<CanvasDetail>(canvasKey(3))
    expect(saved?.items[0]).toMatchObject({ x: 5, y: 6 })
  })

  it("puts an added card into the canvas's data once saved", async () => {
    const send = savingServer()
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => addCard(o, { clientId: "new", taskId: 9, ...geometry }))
    await vi.advanceTimersByTimeAsync(500)
    const saved = queryClient.getQueryData<CanvasDetail>(canvasKey(3))
    expect(saved?.items.map((i) => i.client_id)).toEqual(["c-1", "new"])
    // Taken off later: a delete by the id the server gave it.
    saver.change((o) => removeCards(o, ["new"]))
    await vi.advanceTimersByTimeAsync(500)
    expect(send).toHaveBeenLastCalledWith(3, { items: { delete: [50] } })
  })

  it("sends one batch at a time; what changed meanwhile goes next", async () => {
    let answer: (
      value: Awaited<ReturnType<ReturnType<typeof savingServer>>>
    ) => void = () => {}
    const send = vi.fn(
      (_id: number, body: CanvasChanges) =>
        new Promise<Awaited<ReturnType<ReturnType<typeof savingServer>>>>(
          (resolve) => {
            answer = resolve
            void body
          }
        )
    )
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(500)
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 9 } }]))
    await vi.advanceTimersByTimeAsync(500)
    expect(send).toHaveBeenCalledTimes(1)
    answer({ items: [{ ...item(1, 7), x: 5 }], ids: {}, skipped: [] })
    await vi.advanceTimersByTimeAsync(500)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(3, {
      items: { update: [{ id: 1, x: 9 }] },
    })
  })

  it("retries three times, then says Not saved and waits for Retry", async () => {
    const send = vi
      .fn(savingServer())
      .mockRejectedValue(new NetworkError("offline"))
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000)
    expect(send).toHaveBeenCalledTimes(4)
    expect(saver.getSnapshot()).toMatchObject({
      status: "error",
      error: "Could not reach the server.",
    })
    // The move is still on screen and still waits to be saved.
    expect(saver.getSnapshot().overlay.get("c-1")?.fields).toEqual({ x: 5 })
    expect(saver.unsaved).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(send).toHaveBeenCalledTimes(4)

    send.mockReset().mockImplementation(savingServer())
    saver.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(1)
    expect(saver.getSnapshot().status).toBe("saved")
  })

  it("does not retry an answer that will not change, such as a 422", async () => {
    const send = vi.fn(async () => {
      throw new ApiError(422, "validation_error", "Bad width", null)
    })
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(send).toHaveBeenCalledTimes(1)
    expect(saver.getSnapshot()).toMatchObject({
      status: "error",
      error: "Bad width",
    })
  })

  it("forgets a card whose task went onto the canvas in another tab", async () => {
    const server = savingServer()
    const send = vi
      .fn(server)
      .mockRejectedValueOnce(
        new ApiError(409, "task_already_on_canvas", "Already there", null)
      )
    // The reload after the 409 finds the task's card from the other tab.
    await loadsAs([item(1, 7), item(2, 9, "other-tab")])
    const onDropped = vi.fn()
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send, onDropped })
    saver.change((o) => addCard(o, { clientId: "new", taskId: 9, ...geometry }))
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(10)
    expect(onDropped).toHaveBeenCalledWith(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(3, {
      items: { update: [{ id: 1, x: 5 }] },
    })
    expect(saver.getSnapshot().status).toBe("saved")
  })

  it("takes back sections' moves the server refuses as too deep, once", async () => {
    const server = savingServer()
    const send = vi
      .fn(server)
      .mockRejectedValueOnce(
        new ApiError(
          422,
          "section_nesting",
          "Sections nest at most two deep",
          null
        )
      )
    const s = (id: number): ServerItem => ({
      ...item(id, 0),
      kind: "section",
      task_id: null,
      data: { name: `S${id}`, collapsed: false },
    })
    await loadsAs([item(1, 7), s(2), s(3)])
    queryClient.setQueryData(canvasKey(3), detail([item(1, 7), s(2), s(3)]))
    const onUnnested = vi.fn()
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.setOnUnnested(onUnnested)
    saver.change((o) =>
      changeItems(o, [
        { clientId: "c-3", fields: { parent: "c-2" } },
        { clientId: "c-1", fields: { parent: "c-3", x: 5 } },
      ])
    )
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(10)
    expect(onUnnested).toHaveBeenCalledWith(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(3, {
      items: { update: [{ id: 1, x: 5, parent_client_id: "c-3" }] },
    })
    expect(saver.getSnapshot().status).toBe("saved")
  })

  it("makes a new project section plain when its project was deleted", async () => {
    const server = savingServer()
    const send = vi
      .fn(server)
      .mockRejectedValueOnce(
        new ApiError(404, "project_not_found", "Project not found", null)
      )
    await loadsAs([item(1, 7)])
    const onUnprojected = vi.fn()
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.setOnUnprojected(onUnprojected)
    const data = { name: "Backend", collapsed: false }
    saver.change((o) =>
      addSection(o, {
        clientId: "proj",
        parent: null,
        data,
        projectId: 4,
        ...geometry,
      })
    )
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(10)
    expect(onUnprojected).toHaveBeenCalledWith(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0][1].items?.create?.[0]).toMatchObject({
      project_id: 4,
    })
    const [create] = send.mock.lastCall![1].items!.create!
    expect(create).toMatchObject({ kind: "section", data })
    expect(create).not.toHaveProperty("project_id")
    expect(saver.getSnapshot().status).toBe("saved")
  })

  it("says Not saved if a nesting refusal comes back after that", async () => {
    const refusal = () =>
      new ApiError(
        422,
        "section_nesting",
        "Sections nest at most two deep",
        null
      )
    const send = vi.fn().mockRejectedValue(refusal())
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenCalledTimes(1)
    expect(saver.getSnapshot().status).toBe("error")
  })

  it("forgets a card whose task was deleted meanwhile", async () => {
    const server = savingServer()
    const send = vi
      .fn(server)
      .mockRejectedValueOnce(
        new ApiError(404, "not_found", "Task not found", null)
      )
    await loadsAs([item(1, 7)])
    const taskExists = vi.fn(async (id: number) => id !== 9)
    const saver = new CanvasSaver({
      canvasId: 3,
      queryClient,
      send,
      taskExists,
    })
    saver.change((o) =>
      addCard(o, { clientId: "gone", taskId: 9, ...geometry })
    )
    saver.change((o) =>
      addCard(o, { clientId: "kept", taskId: 10, ...geometry })
    )
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenCalledTimes(2)
    expect(
      send.mock.lastCall?.[1].items?.create?.map((c) =>
        c.kind === "task" ? c.task_id : null
      )
    ).toEqual([10])
  })

  it("sends what waits when the editor closes", async () => {
    const send = savingServer()
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    saver.dispose()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("sends a change that waited behind a batch in flight after the editor closed", async () => {
    let answer: (
      value: Awaited<ReturnType<ReturnType<typeof savingServer>>>
    ) => void = () => {}
    const server = savingServer()
    const send = vi.fn(server).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    )
    queryClient.setQueryData(canvasKey(3), detail([item(1, 7), item(2, 8)]))
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(500)
    saver.change((o) => changeCards(o, [{ clientId: "c-2", fields: { x: 9 } }]))
    saver.dispose()
    answer({ items: [{ ...item(1, 7), x: 5 }], ids: {}, skipped: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(3, {
      items: { update: [{ id: 2, x: 9 }] },
    })
  })

  it("retries the last batch after the editor closed", async () => {
    const send = vi
      .fn(savingServer())
      .mockRejectedValueOnce(new NetworkError("offline"))
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    saver.dispose()
    await vi.advanceTimersByTimeAsync(1000)
    expect(send).toHaveBeenCalledTimes(2)
    expect(saver.getSnapshot().status).toBe("saved")
  })

  it("reloads the canvas again when its save cancelled a reload", async () => {
    let loads = 0
    const queryFn = vi.fn(async () => {
      loads += 1
      return detail([item(1, 7)])
    })
    await queryClient.fetchQuery({ queryKey: canvasKey(3), queryFn })
    let answer: (
      value: Awaited<ReturnType<ReturnType<typeof savingServer>>>
    ) => void = () => {}
    const send = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<ReturnType<typeof savingServer>>>>(
          (resolve) => {
            answer = resolve
          }
        )
    )
    const saver = new CanvasSaver({ canvasId: 3, queryClient, send })
    saver.change((o) => changeCards(o, [{ clientId: "c-1", fields: { x: 5 } }]))
    await vi.advanceTimersByTimeAsync(500)
    // A task changed elsewhere meanwhile: the app reloads the canvas (an
    // invalidation of ["tasks"] does that where the editor observes it).
    let finish: () => void = () => {}
    queryFn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          loads += 1
          finish = () => resolve(detail([]))
        })
    )
    void queryClient.refetchQueries({ queryKey: canvasKey(3) })
    await vi.advanceTimersByTimeAsync(0)
    expect(loads).toBe(2)
    answer({ items: [{ ...item(1, 7), x: 5 }], ids: {}, skipped: [] })
    await vi.advanceTimersByTimeAsync(0)
    finish()
    await vi.advanceTimersByTimeAsync(10)
    expect(loads).toBe(3)
  })
})
