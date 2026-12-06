import { describe, expect, it } from "vitest"

import { ID_MAX, parseRouteId } from "@/lib/route-id"

describe("parseRouteId", () => {
  it("reads a positive whole number", () => {
    expect(parseRouteId("1")).toBe(1)
    expect(parseRouteId("42")).toBe(42)
  })

  it("takes ids up to the server's largest", () => {
    expect(ID_MAX).toBe(2147483647)
    expect(parseRouteId("2147483647")).toBe(2147483647)
  })

  it.each([
    undefined,
    "",
    "abc",
    "0",
    "-2",
    "2.5",
    "07",
    "1e3",
    "2147483648",
    "99999999999",
  ])("rejects %s", (value) => {
    expect(parseRouteId(value)).toBeNull()
  })
})
