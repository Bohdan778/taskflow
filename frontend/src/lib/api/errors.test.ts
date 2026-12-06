import { describe, expect, it } from "vitest"

import {
  ApiError,
  describeError,
  NetworkError,
  toApiError,
} from "@/lib/api/errors"

describe("toApiError", () => {
  it("reads code, message and details from the backend error body", () => {
    const details = [{ loc: ["body", "title"], msg: "Field required" }]
    const error = toApiError(422, {
      error: {
        code: "validation_error",
        message: "Request validation failed",
        details,
      },
    })

    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(422)
    expect(error.code).toBe("validation_error")
    expect(error.message).toBe("Request validation failed")
    expect(error.details).toEqual(details)
  })

  it("keeps the status when the body is not JSON (e.g. a proxy HTML page)", () => {
    const error = toApiError(502, "<html>Bad Gateway</html>")

    expect(error.status).toBe(502)
    expect(error.code).toBe("http_502")
    expect(error.message).toBe("Request failed with status 502")
    expect(error.details).toBeNull()
  })

  it("falls back when the JSON body has another shape", () => {
    const error = toApiError(404, { detail: "Not Found" })

    expect(error.code).toBe("http_404")
    expect(error.message).toBe("Request failed with status 404")
  })
})

describe("describeError", () => {
  it("shows the backend's message for an API error", () => {
    const error = new ApiError(404, "not_found", "Task not found", null)
    expect(describeError(error)).toBe("Task not found")
  })

  it("asks to check the connection for a network error", () => {
    expect(describeError(new NetworkError(new TypeError("fetch")))).toBe(
      "Could not reach the server. Check your connection."
    )
  })

  it("hides a programming error's own message from the user", () => {
    const error = new TypeError("Cannot read properties of undefined")
    expect(describeError(error)).toBe("Something went wrong. Try again.")
  })
})
