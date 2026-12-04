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
})
