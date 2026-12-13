import { useId } from "react"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { AnalyticsPeriod } from "@/features/analytics/api"
import { streakLength } from "@/features/habits/streak"

/** "1 mark", "12 marks". */
function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * Per habit, the marks inside the period and its streaks up to the user's
 * today, in the server's order (oldest habit first). Plain figures, no bars:
 * habits share no scale that a bar could compare them on.
 */
export function HabitsCard({ habits }: { habits: AnalyticsPeriod["habits"] }) {
  const titleId = useId()
  return (
    <Card>
      <CardHeader>
        <CardTitle id={titleId}>Habits</CardTitle>
        <CardDescription>
          Marks in the period, streaks up to today
        </CardDescription>
      </CardHeader>
      <CardContent>
        {habits.length === 0 ? (
          <p className="text-sm text-muted-foreground">No habits yet</p>
        ) : (
          <ul aria-labelledby={titleId} className="flex flex-col gap-4">
            {habits.map((habit) => (
              <li
                key={habit.habit_id}
                className="flex flex-col gap-0.5 text-sm"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate font-medium">
                    {habit.name}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {count(habit.marks, "mark", "marks")}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Current streak{" "}
                  {streakLength(habit.current_streak, habit.streak_unit)} ·
                  Longest{" "}
                  {streakLength(habit.longest_streak, habit.streak_unit)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
