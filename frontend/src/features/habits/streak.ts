import type { components } from "@/lib/api"

export type StreakUnit = components["schemas"]["StreakUnit"]

/**
 * A streak with its unit: days, or weeks for a habit done N times a week
 * (#263).
 */
export function streakLength(count: number, unit: StreakUnit): string {
  const word = unit === "week" ? "week" : "day"
  return `${count} ${word}${count === 1 ? "" : "s"}`
}
