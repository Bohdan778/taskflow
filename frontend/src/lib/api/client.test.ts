import { describe, expect, it, vi } from "vitest"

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

describe("createApiClient with auth", () => {
  function recordingFetch(status: number, seen: Request[] = []) {
    return async (input: Request) => {
      seen.push(input)
      const body =
        status === 200
          ? {}
          : { error: { code: "x", message: "x", details: null } }
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      })
    }
  }

  function session(token: string | null) {
    return { getToken: () => token, onUnauthorized: vi.fn() }
  }

  it("sends the bearer token when there is one", async () => {
    const seen: Request[] = []
    const api = createApiClient(
      "http://api.test",
      recordingFetch(200, seen),
      session("abc")
    )

    await api.GET("/api/v1/users/me")

    expect(seen[0]?.headers.get("Authorization")).toBe("Bearer abc")
  })

  it("sends no Authorization header without a token", async () => {
    const seen: Request[] = []
    const api = createApiClient(
      "http://api.test",
      recordingFetch(200, seen),
      session(null)
    )

    await api.GET("/api/v1/users/me")

    expect(seen[0]?.headers.has("Authorization")).toBe(false)
  })

  it("reports a 401 with the token that was sent and still throws it", async () => {
    const auth = session("abc")
    const api = createApiClient("http://api.test", recordingFetch(401), auth)

    await expect(api.GET("/api/v1/users/me")).rejects.toMatchObject({
      status: 401,
    })
    expect(auth.onUnauthorized).toHaveBeenCalledWith("abc")
  })

  it("does not report a 401 for a request sent without a token", async () => {
    // A wrong password on the login form is a 401 too: it is the form's
    // error, not the end of a session.
    const auth = session(null)
    const api = createApiClient("http://api.test", recordingFetch(401), auth)

    await expect(
      api.POST("/api/v1/auth/login", {
        body: { email: "a@b.c", password: "x" },
      })
    ).rejects.toMatchObject({ status: 401 })
    expect(auth.onUnauthorized).not.toHaveBeenCalled()
  })

  it("keeps a token the request names itself and does not report its 401", async () => {
    // A logout sends the token it ends (#328), whatever the session holds now.
    const seen: Request[] = []
    const auth = session("newer")
    const api = createApiClient(
      "http://api.test",
      recordingFetch(401, seen),
      auth
    )

    await expect(
      api.POST("/api/v1/auth/logout", {
        headers: { Authorization: "Bearer older" },
      })
    ).rejects.toMatchObject({ status: 401 })
    expect(seen[0]?.headers.get("Authorization")).toBe("Bearer older")
    expect(auth.onUnauthorized).not.toHaveBeenCalled()
  })

  it("does not report a 403", async () => {
    const auth = session("abc")
    const api = createApiClient("http://api.test", recordingFetch(403), auth)

    await expect(api.GET("/api/v1/users/me")).rejects.toMatchObject({
      status: 403,
    })
    expect(auth.onUnauthorized).not.toHaveBeenCalled()
  })
})
