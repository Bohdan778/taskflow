import { addDaysTo } from "@/features/calendar/dates"
import type { components } from "@/lib/api"

type Frequency = Pick<
  components["schemas"]["HabitRead"],
  "frequency_type" | "frequency_value"
>

/** Monday to Sunday, as the mask's bits (bit 0 Monday) and the server's weeks. */
export const WEEKDAYS = [
  { short: "Mon", long: "Monday" },
  { short: "Tue", long: "Tuesday" },
  { short: "Wed", long: "Wednesday" },
  { short: "Thu", long: "Thursday" },
  { short: "Fri", long: "Friday" },
  { short: "Sat", long: "Saturday" },
  { short: "Sun", long: "Sunday" },
] as const

export const MONDAY_TO_FRIDAY = 0b0011111
const WEEKEND = 0b1100000

/** 0 for Monday … 6 for Sunday, of a day as YYYY-MM-DD. */
export function weekdayOf(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
}

/** The seven days, Monday first, of the week the day is in. */
export function weekOf(day: string): string[] {
  const monday = addDaysTo(day, -weekdayOf(day))
  return Array.from({ length: 7 }, (_, i) => addDaysTo(monday, i))
}

/**
 * How many marks a week the habit needs, as the server counts it: every
 * day, each day of the mask (bit 0 Monday) or N.
 */
export function weekTarget(habit: Frequency): number {
  const value = habit.frequency_value ?? 0
  switch (habit.frequency_type) {
    case "weekly_count":
      return value
    case "weekdays":
      return WEEKDAYS.filter((_, bit) => (value >> bit) & 1).length
    default:
      return 7
  }
}

/**
 * Whether the habit is due on the day (YYYY-MM-DD), as the server counts
 * it: a habit on set days only on those, any other every day.
 */
export function isScheduled(habit: Frequency, day: string): boolean {
  if (habit.frequency_type !== "weekdays") return true
  return Boolean(((habit.frequency_value ?? 0) >> weekdayOf(day)) & 1)
}

/** A habit's marks: each day's count, and the count a day needs (#263). */
type Marks = {
  target: number
  logs: { log_date: string; count: number }[]
}

/** The marks of the day (YYYY-MM-DD), 0 if none. */
export function countOn(habit: Marks, day: string): number {
  return habit.logs.find((log) => log.log_date === day)?.count ?? 0
}

/** Whether the day's marks reach the habit's target, as the server's done. */
export function isDone(habit: Marks, day: string): boolean {
  return countOn(habit, day) >= habit.target
}

/** The days done among the due days of the day's week, as week_done. */
export function weekDone(habit: Frequency & Marks, day: string): number {
  return weekOf(day).filter((d) => isDone(habit, d) && isScheduled(habit, d))
    .length
}

/** "Every day", "3 times a week", "Weekdays", "Mon, Wed, Fri". */
export function frequencyText(habit: Frequency): string {
  const value = habit.frequency_value ?? 0
  switch (habit.frequency_type) {
    case "weekly_count":
      return value === 1 ? "Once a week" : `${value} times a week`
    case "weekdays":
      if (value === MONDAY_TO_FRIDAY) return "Weekdays"
      if (value === WEEKEND) return "Weekends"
      if (value === 0b1111111) return "Every day"
      return WEEKDAYS.filter((_, bit) => (value >> bit) & 1)
        .map((day) => day.short)
        .join(", ")
    default:
      return "Every day"
  }
}
