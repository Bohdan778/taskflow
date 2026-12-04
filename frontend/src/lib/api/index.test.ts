import { afterEach, describe, expect, it, vi } from "vitest"

import { api } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"

function unauthorized() {
  return new Response(
    JSON.stringify({
      error: { code: "unauthorized", message: "Invalid or expired token" },
    }),
    { status: 401, headers: { "Content-Type": "application/json" } }
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  tokenStore.clearToken("logout")
})

describe("api", () => {
  it("ends the session when the server rejects the current token", async () => {
    tokenStore.setToken("old")
    vi.stubGlobal("fetch", async () => unauthorized())

    await expect(api.GET("/api/v1/users/me")).rejects.toMatchObject({
      status: 401,
    })

    expect(tokenStore.getState()).toEqual({ token: null, endedBy: "expired" })
  })

  it("keeps a new session when a 401 arrives for a token from before it", async () => {
    tokenStore.setToken("old")
    let respond: ((response: Response) => void) | undefined
    vi.stubGlobal(
      "fetch",
      () => new Promise<Response>((resolve) => (respond = resolve))
    )

    const request = api.GET("/api/v1/users/me")
    await vi.waitFor(() => expect(respond).toBeDefined())
    // The user logs out and back in while the old request is in flight.
    tokenStore.setToken("new")
    respond?.(unauthorized())

    await expect(request).rejects.toMatchObject({ status: 401 })
    expect(tokenStore.getToken()).toBe("new")
  })
})
