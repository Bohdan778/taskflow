/**
 * The analytics period in the URL (?period=week|month|year&date=YYYY-MM-DD)
 * and how its days and figures read. Days are calendar days without a
 * timezone: the server resolves them in the user's timezone and returns the
 * period's first and last day, so the client only does day arithmetic.
 */

export type PeriodKind = "week" | "month" | "year"
export type Granularity = "day" | "week"

const KINDS: readonly PeriodKind[] = ["week", "month", "year"]
const DEFAULT_KIND: PeriodKind = "month"
const DAY_MS = 24 * 60 * 60 * 1000

// The days GET /analytics/period accepts (EARLIEST_DAY and LATEST_DAY in
// app/modules/analytics/schemas.py); YYYY-MM-DD strings compare as days.
const EARLIEST_DAY = "0002-01-01"
const LATEST_DAY = "9998-12-31"

/** A YYYY-MM-DD day as the UTC midnight of that day; null if not a real day. */
function toDate(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) return null
  const [year, month, date] = match.slice(1).map(Number)
  // Not Date.UTC: it reads years 0-99 as 1900-1999.
  const value = new Date(0)
  value.setUTCFullYear(year, month - 1, date)
  // 2026-02-29 rolls over to 1 March: not a day.
  return value.getUTCMonth() === month - 1 && value.getUTCDate() === date
    ? value
    : null
}

function fromDate(value: Date): string {
  return value.toISOString().slice(0, 10)
}

function format(day: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    ...options,
  }).format(toDate(day)!)
}

/** Whether the API takes this day (a real day, 0002-01-01 to 9998-12-31). */
export function isApiDay(day: string): boolean {
  return day >= EARLIEST_DAY && day <= LATEST_DAY && toDate(day) !== null
}

/**
 * The period asked for in the URL. Anything else falls back: an unknown
 * period to the month, a date that is not a day the API takes to none (the
 * server's today), so a bad URL never ends on an error page.
 */
export function parsePeriodParams(params: URLSearchParams): {
  period: PeriodKind
  date: string | null
} {
  const kind = params.get("period")
  const date = params.get("date")
  return {
    period: KINDS.includes(kind as PeriodKind)
      ? (kind as PeriodKind)
      : DEFAULT_KIND,
    date: date !== null && isApiDay(date) ? date : null,
  }
}

/** The day `days` away from `day`, e.g. the day before a period starts. */
export function shiftDay(day: string, days: number): string {
  return fromDate(new Date(toDate(day)!.getTime() + days * DAY_MS))
}

/**
 * The first and last day of the week (from Monday), month or year that holds
 * a day, as the server counts them. The page uses it only when the server's
 * answer is missing (a load failed); otherwise the server's start and end.
 */
export function periodBounds(
  kind: PeriodKind,
  day: string
): { start: string; end: string } {
  const year = day.slice(0, 4)
  if (kind === "year") return { start: `${year}-01-01`, end: `${year}-12-31` }
  if (kind === "month") {
    const start = `${day.slice(0, 7)}-01`
    // The day before the first of the next month.
    const next = toDate(start)!
    next.setUTCMonth(next.getUTCMonth() + 1)
    return { start, end: shiftDay(fromDate(next), -1) }
  }
  const weekday = (toDate(day)!.getUTCDay() + 6) % 7 // Monday is 0
  const start = shiftDay(day, -weekday)
  return { start, end: shiftDay(start, 6) }
}

/** "7–13 Dec 2026", "December 2026", "2026"; a custom range like a week. */
export function periodTitle(
  period: PeriodKind | "custom",
  start: string,
  end: string
): string {
  // The year as the URL has it: Intl writes the year 2 as "2", not "0002".
  const [startYear, startMonth] = [start.slice(0, 4), start.slice(5, 7)]
  const [endYear, endMonth] = [end.slice(0, 4), end.slice(5, 7)]
  if (period === "month")
    return `${format(start, { month: "long" })} ${startYear}`
  if (period === "year") return startYear
  const last = `${format(end, { day: "numeric", month: "short" })} ${endYear}`
  if (startYear !== endYear) {
    return `${format(start, { day: "numeric", month: "short" })} ${startYear} – ${last}`
  }
  if (startMonth !== endMonth) {
    return `${format(start, { day: "numeric", month: "short" })} – ${last}`
  }
  return `${format(start, { day: "numeric" })}–${last}`
}

/** A trend bucket: "7 Dec" for a day, "Week of 1 Dec" for a week. */
export function bucketLabel(start: string, granularity: Granularity): string {
  const day = format(start, { day: "numeric", month: "short" })
  return granularity === "week" ? `Week of ${day}` : day
}

/** "45 min", "1 h", "2 h 30 min". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** A share as a whole percent; "—" when there is nothing to divide by. */
export function formatRate(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`
}
