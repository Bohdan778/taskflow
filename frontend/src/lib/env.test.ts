import { describe, expect, it } from "vitest"

import { parseApiUrl } from "@/lib/env"

describe("parseApiUrl", () => {
  it("throws a clear error when VITE_API_URL is missing", () => {
    expect(() => parseApiUrl(undefined)).toThrow(/VITE_API_URL is not set/)
  })

  it("throws when VITE_API_URL is blank", () => {
    expect(() => parseApiUrl("  ")).toThrow(/VITE_API_URL is not set/)
  })

  it("strips trailing slashes so paths do not get a double slash", () => {
    expect(parseApiUrl("http://localhost:8000/")).toBe("http://localhost:8000")
    expect(parseApiUrl("https://api.example.com//")).toBe(
      "https://api.example.com"
    )
  })

  it("keeps a URL without a trailing slash as is", () => {
    expect(parseApiUrl("http://localhost:8000")).toBe("http://localhost:8000")
  })

  it("keeps a path prefix the backend is served under", () => {
    expect(parseApiUrl("https://example.com/taskflow/")).toBe(
      "https://example.com/taskflow"
    )
  })

  it.each(["localhost:8000", "api.example.com", "/api"])(
    "rejects %s, which has no http(s) scheme",
    (value) => {
      expect(() => parseApiUrl(value)).toThrow(
        /VITE_API_URL must be an http\(s\) URL/
      )
    }
  )

  it("rejects a non-http scheme", () => {
    expect(() => parseApiUrl("ftp://example.com")).toThrow(
      /VITE_API_URL must be an http\(s\) URL/
    )
  })

  it.each([
    "http://localhost:8000/?debug=1",
    "http://localhost:8000?",
    "http://localhost:8000/#",
    "http://localhost:8000/#/app",
    "http://user:secret@localhost:8000",
  ])("rejects %s, which has a query, fragment or credentials", (value) => {
    expect(() => parseApiUrl(value)).toThrow(
      /VITE_API_URL must be a plain URL without a query, fragment or credentials/
    )
  })

  it("suggests the URL without /api/v1", () => {
    expect(() => parseApiUrl("http://localhost:8000/api/v1/")).toThrow(
      'Use "http://localhost:8000".'
    )
  })

  it.each(["http://localhost:8000/api/v1", "http://localhost:8000/api/v1/"])(
    "rejects %s, because request paths already start with /api/v1",
    (value) => {
      expect(() => parseApiUrl(value)).toThrow(
        /VITE_API_URL must not end with \/api\/v1/
      )
    }
  )
})
