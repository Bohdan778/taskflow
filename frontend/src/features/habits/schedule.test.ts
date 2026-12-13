import { describe, expect, it } from "vitest"

import {
  frequencyText,
  isScheduled,
  weekDone,
  weekOf,
  weekTarget,
} from "./schedule"

const workdays = {
  frequency_type: "weekdays",
  frequency_value: 0b0011111,
} as const
const twice = { frequency_type: "weekly_count", frequency_value: 2 } as const

describe("weekTarget", () => {
  it("counts the marks a week needs, as the server does", () => {
    expect(weekTarget({ frequency_type: "daily", frequency_value: null })).toBe(
      7
    )
    expect(
      weekTarget({ frequency_type: "weekly_count", frequency_value: 3 })
    ).toBe(3)
    expect(weekTarget(workdays)).toBe(5)
    // Monday, Wednesday, Friday.
    expect(
      weekTarget({ frequency_type: "weekdays", frequency_value: 0b0010101 })
    ).toBe(3)
  })
})

describe("isScheduled", () => {
  it("is due on the set days only, any other habit every day", () => {
    // 2026-12-07 is a Monday, 2026-12-12 a Saturday.
    expect(isScheduled(workdays, "2026-12-07")).toBe(true)
    expect(isScheduled(workdays, "2026-12-11")).toBe(true)
    expect(isScheduled(workdays, "2026-12-12")).toBe(false)
    expect(isScheduled(twice, "2026-12-12")).toBe(true)
  })
})

describe("weekOf and weekDone", () => {
  it("runs Monday to Sunday and counts only due days", () => {
    expect(weekOf("2026-12-09")).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
    ])
    const logs = ["2026-12-06", "2026-12-07", "2026-12-12"].map((log_date) => ({
      log_date,
    }))
    // Sunday the 6th is last week; Saturday the 12th is a day off.
    expect(weekDone({ ...workdays, logs }, "2026-12-09")).toBe(1)
    expect(weekDone({ ...twice, logs }, "2026-12-09")).toBe(2)
  })
})

describe("frequencyText", () => {
  it("says how often in words", () => {
    expect(
      frequencyText({ frequency_type: "daily", frequency_value: null })
    ).toBe("Every day")
    expect(
      frequencyText({ frequency_type: "weekly_count", frequency_value: 1 })
    ).toBe("Once a week")
    expect(frequencyText(twice)).toBe("2 times a week")
    expect(frequencyText(workdays)).toBe("Weekdays")
    expect(
      frequencyText({ frequency_type: "weekdays", frequency_value: 0b1100000 })
    ).toBe("Weekends")
    expect(
      frequencyText({ frequency_type: "weekdays", frequency_value: 0b0010101 })
    ).toBe("Mon, Wed, Fri")
  })
})
