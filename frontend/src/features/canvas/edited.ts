import { TZDate } from "@date-fns/tz"
import { differenceInCalendarDays } from "date-fns"

import { shortDate } from "@/features/tasks/task-card"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`
}

/**
 * When a canvas was last changed, as its card says it: "Edited just now",
 * "Edited 5 minutes ago", "Edited 2 hours ago" the same day in tz,
 * "Edited yesterday", then "Edited 5 Dec" (with the year when it is not
 * this year).
 */
export function editedLabel(
  updatedAt: string,
  tz: string,
  now = new Date()
): string {
  const at = new Date(updatedAt)
  // Never negative: a clock a little ahead of the server's.
  const ago = Math.max(0, now.getTime() - at.getTime())
  if (ago < MINUTE) return "Edited just now"
  if (ago < HOUR)
    return `Edited ${plural(Math.floor(ago / MINUTE), "minute")} ago`
  const days = differenceInCalendarDays(new TZDate(now, tz), new TZDate(at, tz))
  if (days === 0) return `Edited ${plural(Math.floor(ago / HOUR), "hour")} ago`
  if (days === 1) return "Edited yesterday"
  return `Edited ${shortDate(updatedAt, tz, now)}`
}

/** "1 item", "24 items" */
export function itemsLabel(count: number): string {
  return plural(count, "item")
}
