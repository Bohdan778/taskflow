import { describe, expect, it } from "vitest"

import { streakLength } from "./streak"

describe("streakLength", () => {
  it("says days, or weeks for a habit done N times a week", () => {
    expect(streakLength(1, "day")).toBe("1 day")
    expect(streakLength(4, "day")).toBe("4 days")
    expect(streakLength(1, "week")).toBe("1 week")
    expect(streakLength(3, "week")).toBe("3 weeks")
  })
})
