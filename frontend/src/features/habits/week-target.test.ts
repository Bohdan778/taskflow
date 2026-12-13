import { describe, expect, it } from "vitest"

import { weekTarget } from "./api"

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
