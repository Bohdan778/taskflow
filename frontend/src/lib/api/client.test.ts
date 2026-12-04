import { describe, expect, it } from "vitest"

import { createApiClient } from "@/lib/api/client"
import { ApiError, NetworkError } from "@/lib/api/errors"

function fakeFetch(status: number, body: unknown, seen: string[] = []) {
  return async (input: Request) => {
    seen.push(input.url)
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  }
}

describe("createApiClient", () => {
  it("calls the API under the configured base URL", async () => {
    const seen: string[] = []
    const api = createApiClient("http://api.test", fakeFetch(200, {}, seen))

    await api.GET("/api/v1/users/me")

    expect(seen).toEqual(["http://api.test/api/v1/users/me"])
  })

  it("returns data for a successful response", async () => {
    const user = { id: 1, email: "a@b.c" }
    const api = createApiClient("http://api.test", fakeFetch(200, user))

    const { data } = await api.GET("/api/v1/users/me")

    expect(data).toEqual(user)
  })

  it("throws ApiError with the backend code for an error response", async () => {
    const api = createApiClient(
      "http://api.test",
      fakeFetch(404, {
        error: { code: "not_found", message: "Task not found", details: null },
      })
    )

    const request = api.GET("/api/v1/tasks/{task_id}", {
      params: { path: { task_id: 1 } },
    })

    await expect(request).rejects.toBeInstanceOf(ApiError)
    await expect(request).rejects.toMatchObject({
      status: 404,
      code: "not_found",
      message: "Task not found",
    })
  })

  it("throws NetworkError when fetch itself fails", async () => {
    const cause = new TypeError("Failed to fetch")
    const api = createApiClient("http://api.test", () => Promise.reject(cause))

    const request = api.GET("/api/v1/users/me")

    await expect(request).rejects.toBeInstanceOf(NetworkError)
    await expect(request).rejects.toMatchObject({ cause })
  })

  it("passes an aborted request through as is", async () => {
    const abort = new DOMException("The user aborted a request.", "AbortError")
    const api = createApiClient("http://api.test", () => Promise.reject(abort))

    await expect(api.GET("/api/v1/users/me")).rejects.toBe(abort)
  })
})
