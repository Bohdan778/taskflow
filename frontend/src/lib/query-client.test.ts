import { describe, expect, it } from "vitest"

import { ApiError, NetworkError } from "@/lib/api/errors"
import { shouldRetry } from "@/lib/query-client"

const apiError = (status: number) =>
  new ApiError(status, `http_${status}`, "failed", null)

describe("shouldRetry", () => {
  it.each([400, 401, 403, 404, 409, 422])(
    "does not retry a %i client error",
    (status) => {
      expect(shouldRetry(0, apiError(status))).toBe(false)
    }
  )

  it.each([408, 429])("retries a %i, which can pass later", (status) => {
    expect(shouldRetry(0, apiError(status))).toBe(true)
  })

  it("retries server errors", () => {
    expect(shouldRetry(0, apiError(500))).toBe(true)
    expect(shouldRetry(2, apiError(503))).toBe(true)
  })

  const networkError = () => new NetworkError(new TypeError("Failed to fetch"))

  it("retries network errors", () => {
    expect(shouldRetry(0, networkError())).toBe(true)
  })

  it("does not retry a TypeError thrown by the query function", () => {
    expect(
      shouldRetry(
        0,
        new TypeError("Cannot read properties of undefined (reading 'map')")
      )
    ).toBe(false)
  })

  it("does not retry a 2xx body that is not JSON", () => {
    expect(
      shouldRetry(0, new SyntaxError("Unexpected token '<' in JSON"))
    ).toBe(false)
  })

  it("does not retry a bug in the query function", () => {
    expect(shouldRetry(0, new Error("something broke"))).toBe(false)
  })

  it("stops after three failures", () => {
    expect(shouldRetry(3, apiError(500))).toBe(false)
    expect(shouldRetry(3, apiError(429))).toBe(false)
    expect(shouldRetry(3, networkError())).toBe(false)
  })
})
