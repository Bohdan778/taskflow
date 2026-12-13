import { describe, expect, it } from "vitest"

import {
  countOn,
  frequencyText,
  isDone,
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
      count: 1,
    }))
    // Sunday the 6th is last week; Saturday the 12th is a day off.
    expect(weekDone({ ...workdays, target: 1, logs }, "2026-12-09")).toBe(1)
    expect(weekDone({ ...twice, target: 1, logs }, "2026-12-09")).toBe(2)
  })

  it("counts only the days whose marks reach the target", () => {
    const logs = [
      { log_date: "2026-12-07", count: 3 },
      { log_date: "2026-12-08", count: 2 },
      { log_date: "2026-12-09", count: 4 },
    ]
    expect(weekDone({ ...workdays, target: 3, logs }, "2026-12-09")).toBe(2)
  })
})

describe("countOn and isDone", () => {
  const water = {
    target: 3,
    logs: [
      { log_date: "2026-12-07", count: 2 },
      { log_date: "2026-12-08", count: 3 },
    ],
  }

  it("reads the day's count, 0 for a day with no marks", () => {
    expect(countOn(water, "2026-12-07")).toBe(2)
    expect(countOn(water, "2026-12-09")).toBe(0)
  })

  it("is done once the count reaches the target", () => {
    expect(isDone(water, "2026-12-07")).toBe(false)
    expect(isDone(water, "2026-12-08")).toBe(true)
    expect(isDone({ ...water, target: 2 }, "2026-12-07")).toBe(true)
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
