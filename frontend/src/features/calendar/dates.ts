/**
 * Calendar date logic. Everything is computed in the user's timezone from
 * their settings, never the browser's: a "day" is a local calendar day
 * there, written YYYY-MM-DD. Intervals are half-open [start, end), like the
 * events on the server.
 */
import { TZDate } from "@date-fns/tz"
// Per-function modules, not the "date-fns" barrel: the barrel pulls in
// every function (hundreds of modules) wherever the app is loaded unbundled.
import { addDays } from "date-fns/addDays"
import { addMonths } from "date-fns/addMonths"
import { endOfMonth } from "date-fns/endOfMonth"
import { format } from "date-fns/format"
import { startOfMonth } from "date-fns/startOfMonth"

export type CalendarView = "day" | "3day" | "week" | "month"
export type Interval = { start: Date; end: Date }

const VIEWS: readonly CalendarView[] = ["day", "3day", "week", "month"]
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
const MINUTE = 60_000

/** The view from the URL, or `fallback` if there is none or it is unknown. */
export function parseView(
  value: string | null,
  fallback: CalendarView = "week"
): CalendarView {
  return VIEWS.find((v) => v === value) ?? fallback
}

/** A calendar day as a date at midnight UTC: for day arithmetic only. */
function calendarDate(day: string): TZDate {
  const [, y, m, d] = DAY_RE.exec(day)!
  return new TZDate(Number(y), Number(m) - 1, Number(d), "UTC")
}

function dayOf(date: Date): string {
  return format(date, "yyyy-MM-dd")
}

function isRealDay(y: number, m: number, d: number): boolean {
  const date = new Date(Date.UTC(y, m - 1, d))
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  )
}

/** Today in tz. */
export function today(tz: string, now: Date = new Date()): string {
  return dayOf(new TZDate(now, tz))
}

/** A YYYY-MM-DD day from the URL, or today in tz if it is not a real day. */
export function parseDay(value: string | null, tz: string, now?: Date): string {
  const match = value === null ? null : DAY_RE.exec(value)
  if (
    match &&
    isRealDay(Number(match[1]), Number(match[2]), Number(match[3]))
  ) {
    return value!
  }
  return today(tz, now)
}

export function addDaysTo(day: string, amount: number): string {
  return dayOf(addDays(calendarDate(day), amount))
}

function mondayOf(day: string): string {
  const weekday = calendarDate(day).getDay() // 0 = Sunday
  return addDaysTo(day, -((weekday + 6) % 7))
}

function daysFrom(first: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDaysTo(first, i))
}

/**
 * The local days a view shows; weeks run Monday to Sunday, three days start
 * at the day itself (as in Google Calendar).
 */
export function visibleDays(view: CalendarView, day: string): string[] {
  if (view === "day") return [day]
  if (view === "3day") return daysFrom(day, 3)
  if (view === "week") return daysFrom(mondayOf(day), 7)
  const date = calendarDate(day)
  const first = mondayOf(dayOf(startOfMonth(date)))
  const last = addDaysTo(mondayOf(dayOf(endOfMonth(date))), 6)
  const count =
    (calendarDate(last).getTime() - calendarDate(first).getTime()) /
      (24 * 3600_000) +
    1
  return daysFrom(first, count)
}

/** The instant a local day starts in tz. */
export function dayStart(day: string, tz: string): Date {
  const [, y, m, d] = DAY_RE.exec(day)!
  return new Date(new TZDate(Number(y), Number(m) - 1, Number(d), tz).getTime())
}

/** From the start of the first day to the start of the day after the last. */
export function rangeOf(days: string[], tz: string): Interval {
  return {
    start: dayStart(days[0], tz),
    end: dayStart(addDaysTo(days[days.length - 1], 1), tz),
  }
}

export function shiftDay(
  view: CalendarView,
  day: string,
  step: -1 | 1
): string {
  if (view === "day") return addDaysTo(day, step)
  if (view === "3day") return addDaysTo(day, 3 * step)
  if (view === "week") return addDaysTo(day, 7 * step)
  return dayOf(addMonths(calendarDate(day), step))
}

/** The heading of a view, e.g. "7 – 13 Dec 2026". */
export function titleOf(view: CalendarView, day: string): string {
  if (view === "day") return format(calendarDate(day), "EEE, d MMM yyyy")
  if (view === "month") return format(calendarDate(day), "MMMM yyyy")
  const days = visibleDays(view, day)
  return rangeTitle(days[0], days[days.length - 1])
}

/**
 * A run of days, e.g. "7 – 13 Dec 2026": the first day's month and year
 * only where they differ from the last's.
 */
export function rangeTitle(firstDay: string, lastDay: string): string {
  const first = calendarDate(firstDay)
  const last = calendarDate(lastDay)
  const end = format(last, "d MMM yyyy")
  if (first.getFullYear() !== last.getFullYear()) {
    return `${format(first, "d MMM yyyy")} – ${end}`
  }
  if (first.getMonth() !== last.getMonth()) {
    return `${format(first, "d MMM")} – ${end}`
  }
  return `${format(first, "d")} – ${end}`
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end
}

/** Minutes past local midnight shown on the clock in tz. */
function wallMinutes(at: Date, tz: string): number {
  const local = new TZDate(at, tz)
  return local.getHours() * 60 + local.getMinutes()
}

/**
 * Where an event sits in a day's column: top and height in minutes of the
 * local wall clock, clipped to the day, or null if it does not intersect the
 * day. Wall-clock minutes keep the hour rows right on a DST day.
 */
export function segmentOn(
  event: Interval,
  day: string,
  tz: string
): { top: number; height: number } | null {
  const bounds = rangeOf([day], tz)
  if (!overlaps(event, bounds)) return null
  const from = event.start > bounds.start ? event.start : bounds.start
  const top = event.start > bounds.start ? wallMinutes(from, tz) : 0
  const bottom = event.end < bounds.end ? wallMinutes(event.end, tz) : 24 * 60
  const elapsed = Math.round(
    ((event.end < bounds.end ? event.end : bounds.end).getTime() -
      from.getTime()) /
      MINUTE
  )
  // A fall-back hour repeats on the clock: fall back to the real duration.
  return { top, height: bottom > top ? bottom - top : elapsed }
}

/** A value for <input type="datetime-local"> showing the instant in tz. */
export function toLocalInput(at: Date, tz: string): string {
  return format(new TZDate(at, tz), "yyyy-MM-dd'T'HH:mm")
}

/** The instant a datetime-local value means in tz, or null if it is not one. */
export function fromLocalInput(value: string, tz: string): Date | null {
  const match = LOCAL_RE.exec(value)
  if (!match) return null
  const [y, m, d, h, min] = match.slice(1).map(Number)
  if (!isRealDay(y, m, d) || h > 23 || min > 59) return null
  return new Date(new TZDate(y, m - 1, d, h, min, tz).getTime())
}

/** A local time of day, e.g. "09:30". */
export function timeOf(at: Date, tz: string): string {
  return format(new TZDate(at, tz), "HH:mm")
}

/** A day as a short label, e.g. "Mon 7". */
export function dayLabel(day: string, pattern = "EEE d"): string {
  return format(calendarDate(day), pattern)
}
