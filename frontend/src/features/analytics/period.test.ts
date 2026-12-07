import { describe, expect, it } from "vitest"

import {
  bucketLabel,
  formatMinutes,
  formatRate,
  isApiDay,
  periodBounds,
  parsePeriodParams,
  periodTitle,
  shiftDay,
} from "@/features/analytics/period"

const params = (query: string) => new URLSearchParams(query)

describe("parsePeriodParams", () => {
  it("opens the current month by default", () => {
    expect(parsePeriodParams(params(""))).toEqual({
      period: "month",
      date: null,
    })
  })

  it("reads a period and a day", () => {
    expect(parsePeriodParams(params("period=week&date=2026-12-07"))).toEqual({
      period: "week",
      date: "2026-12-07",
    })
  })

  it("ignores unknown values instead of asking the API for them", () => {
    expect(parsePeriodParams(params("period=decade&date=2026-13-40"))).toEqual({
      period: "month",
      date: null,
    })
    // A well-formed string that is not a day.
    expect(parsePeriodParams(params("period=year&date=2026-02-29"))).toEqual({
      period: "year",
      date: null,
    })
    expect(parsePeriodParams(params("date=7.12.2026"))).toEqual({
      period: "month",
      date: null,
    })
  })

  it("keeps to the days the API accepts, 0002-01-01 to 9998-12-31", () => {
    const dateOf = (query: string) => parsePeriodParams(params(query)).date
    expect(dateOf("date=0002-01-01")).toBe("0002-01-01")
    expect(dateOf("date=9998-12-31")).toBe("9998-12-31")
    expect(dateOf("date=0001-12-31")).toBeNull()
    expect(dateOf("date=9999-01-01")).toBeNull()
    expect(dateOf("date=0004-02-29")).toBe("0004-02-29")
    // A year 0-99 is that year, not 1900-1999.
    expect(dateOf("date=0050-03-01")).toBe("0050-03-01")
    expect(dateOf("date=0003-02-29")).toBeNull()
  })
})

describe("isApiDay", () => {
  it("says whether the API takes a day", () => {
    expect(isApiDay("0002-01-01")).toBe(true)
    expect(isApiDay("0001-12-31")).toBe(false)
    expect(isApiDay("9998-12-31")).toBe(true)
    expect(isApiDay("9999-01-01")).toBe(false)
  })
})

describe("shiftDay", () => {
  it("moves across month and year ends", () => {
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28")
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01")
    expect(shiftDay("2028-02-28", 1)).toBe("2028-02-29")
  })

  it("stays in years 0-99 instead of jumping to the 1900s", () => {
    expect(shiftDay("0050-03-01", -1)).toBe("0050-02-28")
    expect(shiftDay("0002-01-01", -1)).toBe("0001-12-31")
  })
})

describe("periodBounds", () => {
  it("gives the first and last day of the week (from Monday), month or year", () => {
    expect(periodBounds("week", "2026-12-07")).toEqual({
      start: "2026-12-07",
      end: "2026-12-13",
    })
    // A Sunday belongs to the week that started on the Monday before.
    expect(periodBounds("week", "2026-12-06")).toEqual({
      start: "2026-11-30",
      end: "2026-12-06",
    })
    expect(periodBounds("month", "2028-02-10")).toEqual({
      start: "2028-02-01",
      end: "2028-02-29",
    })
    expect(periodBounds("year", "0050-06-01")).toEqual({
      start: "0050-01-01",
      end: "0050-12-31",
    })
  })
})

describe("periodTitle", () => {
  it("names a week by its days", () => {
    expect(periodTitle("week", "2026-12-07", "2026-12-13")).toBe(
      "7–13 Dec 2026"
    )
    expect(periodTitle("week", "2026-11-30", "2026-12-06")).toBe(
      "30 Nov – 6 Dec 2026"
    )
    expect(periodTitle("week", "2025-12-29", "2026-01-04")).toBe(
      "29 Dec 2025 – 4 Jan 2026"
    )
  })

  it("names a month and a year", () => {
    expect(periodTitle("month", "2026-12-01", "2026-12-31")).toBe(
      "December 2026"
    )
    expect(periodTitle("year", "2026-01-01", "2026-12-31")).toBe("2026")
  })
})

describe("bucketLabel", () => {
  it("names a day, or the week a bucket starts", () => {
    expect(bucketLabel("2026-12-07", "day")).toBe("7 Dec")
    expect(bucketLabel("2026-12-01", "week")).toBe("Week of 1 Dec")
  })
})

describe("formatMinutes", () => {
  it("gives minutes, hours, or both", () => {
    expect(formatMinutes(45)).toBe("45 min")
    expect(formatMinutes(60)).toBe("1 h")
    expect(formatMinutes(150)).toBe("2 h 30 min")
    expect(formatMinutes(1500)).toBe("25 h")
  })
})

describe("formatRate", () => {
  it("rounds to a percent, and has no rate without tasks", () => {
    expect(formatRate(0.6667)).toBe("67%")
    expect(formatRate(0)).toBe("0%")
    expect(formatRate(1)).toBe("100%")
    expect(formatRate(null)).toBe("—")
  })
})
