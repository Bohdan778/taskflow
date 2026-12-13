import { describe, expect, it } from "vitest"

import { isScheduled, weekTarget } from "./api"

describe("weekTarget", () => {
  it("counts the marks a week needs, as the server does", () => {
    expect(weekTarget({ frequency_type: "daily", frequency_value: null })).toBe(
      7
    )
    expect(
      weekTarget({ frequency_type: "weekly_count", frequency_value: 3 })
    ).toBe(3)
    // Monday to Friday.
    expect(
      weekTarget({ frequency_type: "weekdays", frequency_value: 0b0011111 })
    ).toBe(5)
    // Monday, Wednesday, Friday.
    expect(
      weekTarget({ frequency_type: "weekdays", frequency_value: 0b0010101 })
    ).toBe(3)
  })
})

describe("isScheduled", () => {
  it("is due on the set days only, any other habit every day", () => {
    const workdays = {
      frequency_type: "weekdays",
      frequency_value: 0b0011111,
    } as const
    // 2026-12-07 is a Monday, 2026-12-12 a Saturday.
    expect(isScheduled(workdays, "2026-12-07")).toBe(true)
    expect(isScheduled(workdays, "2026-12-11")).toBe(true)
    expect(isScheduled(workdays, "2026-12-12")).toBe(false)
    expect(
      isScheduled(
        { frequency_type: "weekly_count", frequency_value: 2 },
        "2026-12-12"
      )
    ).toBe(true)
  })
})
