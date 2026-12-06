import { describe, expect, it } from "vitest"

import {
  dayStart,
  fromLocalInput,
  overlaps,
  parseDay,
  parseView,
  rangeOf,
  segmentOn,
  shiftDay,
  titleOf,
  toLocalInput,
  visibleDays,
} from "@/features/calendar/dates"

const KYIV = "Europe/Kyiv"
const utc = (iso: string) => new Date(iso)
const span = (start: string, end: string) => ({
  start: utc(start),
  end: utc(end),
})

describe("parseView / parseDay", () => {
  it("defaults to the week view", () => {
    expect(parseView(null)).toBe("week")
    expect(parseView("year")).toBe("week")
    expect(parseView("month")).toBe("month")
    expect(parseView("3day")).toBe("3day")
  })

  it("falls back to the view it is given, e.g. three days on a phone", () => {
    expect(parseView(null, "3day")).toBe("3day")
    expect(parseView("year", "3day")).toBe("3day")
    expect(parseView("week", "3day")).toBe("week")
  })

  it("keeps a valid day and falls back to today in the user's timezone", () => {
    // 22:30 UTC is already the next day in Kyiv.
    const now = utc("2026-12-07T22:30:00Z")
    expect(parseDay("2026-12-01", KYIV, now)).toBe("2026-12-01")
    expect(parseDay(null, KYIV, now)).toBe("2026-12-08")
    expect(parseDay("2026-02-30", KYIV, now)).toBe("2026-12-08")
    expect(parseDay("7.12.2026", "UTC", now)).toBe("2026-12-07")
  })
})

describe("visibleDays", () => {
  it("is the day itself for the day view", () => {
    expect(visibleDays("day", "2026-12-09")).toEqual(["2026-12-09"])
  })

  it("is the day and the two after it for the three-day view", () => {
    expect(visibleDays("3day", "2026-12-31")).toEqual([
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ])
  })

  it("is Monday to Sunday for the week view", () => {
    expect(visibleDays("week", "2026-12-09")).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
    ])
    expect(visibleDays("week", "2026-12-13")[0]).toBe("2026-12-07")
  })

  it("is whole weeks around the month for the month view", () => {
    const days = visibleDays("month", "2026-12-20")
    expect(days).toHaveLength(35)
    expect(days[0]).toBe("2026-11-30")
    expect(days.at(-1)).toBe("2027-01-03")
  })
})

describe("rangeOf / dayStart", () => {
  it("runs from local midnight to the local midnight after the last day", () => {
    expect(rangeOf(["2026-12-07"], KYIV)).toEqual(
      span("2026-12-06T22:00:00Z", "2026-12-07T22:00:00Z")
    )
    expect(rangeOf(visibleDays("week", "2026-12-07"), KYIV)).toEqual(
      span("2026-12-06T22:00:00Z", "2026-12-13T22:00:00Z")
    )
  })

  it("follows DST: the spring-forward day is 23 hours long", () => {
    const { start, end } = rangeOf(["2027-03-28"], KYIV)
    expect(end.getTime() - start.getTime()).toBe(23 * 3600_000)
    expect(dayStart("2027-03-29", KYIV)).toEqual(utc("2027-03-28T21:00:00Z"))
  })
})

describe("shiftDay / titleOf", () => {
  it("moves by a day, a week or a month", () => {
    expect(shiftDay("day", "2026-12-31", 1)).toBe("2027-01-01")
    expect(shiftDay("3day", "2026-12-07", 1)).toBe("2026-12-10")
    expect(shiftDay("3day", "2026-12-07", -1)).toBe("2026-12-04")
    expect(shiftDay("week", "2026-12-07", -1)).toBe("2026-11-30")
    expect(shiftDay("month", "2026-03-31", -1)).toBe("2026-02-28")
  })

  it("names the visible period", () => {
    expect(titleOf("day", "2026-12-07")).toBe("Mon, 7 Dec 2026")
    expect(titleOf("3day", "2026-12-07")).toBe("7 – 9 Dec 2026")
    expect(titleOf("3day", "2026-11-29")).toBe("29 Nov – 1 Dec 2026")
    expect(titleOf("3day", "2026-12-31")).toBe("31 Dec 2026 – 2 Jan 2027")
    expect(titleOf("week", "2026-12-09")).toBe("7 – 13 Dec 2026")
    expect(titleOf("week", "2026-12-01")).toBe("30 Nov – 6 Dec 2026")
    expect(titleOf("week", "2026-12-30")).toBe("28 Dec 2026 – 3 Jan 2027")
    expect(titleOf("month", "2026-12-20")).toBe("December 2026")
  })
})

describe("segmentOn", () => {
  it("places an event by local wall-clock minutes", () => {
    // 22:30-23:30 UTC is 00:30-01:30 the next day in Kyiv.
    const event = span("2026-12-07T22:30:00Z", "2026-12-07T23:30:00Z")
    expect(segmentOn(event, "2026-12-07", KYIV)).toBeNull()
    expect(segmentOn(event, "2026-12-08", KYIV)).toEqual({
      top: 30,
      height: 60,
    })
  })

  it("splits an event across midnight between the two days", () => {
    // 23:00-01:00 Kyiv.
    const event = span("2026-12-07T21:00:00Z", "2026-12-07T23:00:00Z")
    expect(segmentOn(event, "2026-12-07", KYIV)).toEqual({
      top: 23 * 60,
      height: 60,
    })
    expect(segmentOn(event, "2026-12-08", KYIV)).toEqual({ top: 0, height: 60 })
  })

  it("keeps the hour rows on a DST day", () => {
    // 04:00-05:00 local on the spring-forward day sits on the 04 row.
    const event = span("2027-03-28T01:00:00Z", "2027-03-28T02:00:00Z")
    expect(segmentOn(event, "2027-03-28", KYIV)).toEqual({
      top: 4 * 60,
      height: 60,
    })
  })

  it("does not count an event that only touches the day", () => {
    const event = span("2026-12-06T21:00:00Z", "2026-12-06T22:00:00Z")
    expect(segmentOn(event, "2026-12-07", KYIV)).toBeNull()
  })
})

describe("local input values", () => {
  it("reads and writes datetime-local values in the user's timezone", () => {
    const d = utc("2026-12-07T08:00:00Z")
    expect(toLocalInput(d, KYIV)).toBe("2026-12-07T10:00")
    expect(fromLocalInput("2026-12-07T10:00", KYIV)).toEqual(d)
    expect(
      fromLocalInput(toLocalInput(d, "America/New_York"), "America/New_York")
    ).toEqual(d)
  })

  it("rejects what is not a local date and time", () => {
    expect(fromLocalInput("", KYIV)).toBeNull()
    expect(fromLocalInput("2026-12-07", KYIV)).toBeNull()
    expect(fromLocalInput("2026-02-30T10:00", KYIV)).toBeNull()
  })
})

describe("overlaps", () => {
  it("uses half-open intervals", () => {
    const a = span("2026-12-07T09:00:00Z", "2026-12-07T10:00:00Z")
    expect(
      overlaps(a, span("2026-12-07T10:00:00Z", "2026-12-07T11:00:00Z"))
    ).toBe(false)
    expect(
      overlaps(a, span("2026-12-07T09:59:00Z", "2026-12-07T11:00:00Z"))
    ).toBe(true)
    expect(
      overlaps(a, span("2026-12-07T08:00:00Z", "2026-12-07T12:00:00Z"))
    ).toBe(true)
  })
})
