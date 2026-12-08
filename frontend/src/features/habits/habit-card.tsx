import { cn } from "cn"
import { CheckIcon, FlameIcon, Trash2Icon, TrophyIcon } from "lucide-react"

import { useShownQuery } from "@/components/query-state"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { dayLabel } from "@/features/calendar/dates"
import { useHabitStats, type Habit } from "@/features/habits/api"

const days = (count: number) => `${count} ${count === 1 ? "day" : "days"}`

/** The current and longest streak, or a way to load them again. */
function Streaks({ habit }: { habit: Habit }) {
  const stats = useHabitStats(habit.id)
  const { data, showsError, fetching } = useShownQuery(stats)
  if (data) {
    return (
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span className="flex items-center gap-1.5">
          <FlameIcon aria-hidden="true" className="size-4" />
          Current streak: {days(data.current_streak)}
        </span>
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <TrophyIcon aria-hidden="true" className="size-4" />
          Longest streak: {days(data.longest_streak)}
        </span>
      </p>
    )
  }
  if (showsError) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        Streaks did not load.
        <Button
          variant="outline"
          size="sm"
          disabled={fetching}
          focusableWhenDisabled
          aria-label={`Retry streaks of ${habit.name}`}
          onClick={() => void stats.refetch()}
        >
          Retry
        </Button>
      </p>
    )
  }
  return <Skeleton className="h-5 w-56 max-w-full" />
}

type HabitCardProps = {
  habit: Habit
  /** The days to show, oldest first. */
  week: string[]
  today: string
  /** The days of this habit being saved. */
  saving: Set<string>
  onToggle(day: string, done: boolean): void
  onDelete(): void
}

/** One habit: its streaks and a toggle for each day of the week shown. */
export function HabitCard({
  habit,
  week,
  today,
  saving,
  onToggle,
  onDelete,
}: HabitCardProps) {
  const marked = new Set(habit.logs.map((log) => log.log_date))
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="wrap-break-word">{habit.name}</h2>
        </CardTitle>
        {habit.description && (
          <CardDescription className="wrap-break-word">
            {habit.description}
          </CardDescription>
        )}
        <CardAction>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Delete "${habit.name}"`}
            onClick={onDelete}
          >
            <Trash2Icon aria-hidden="true" />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Streaks habit={habit} />
        <div
          role="group"
          aria-label={`Days of ${habit.name}`}
          className="grid max-w-md grid-cols-7 gap-1"
        >
          {week.map((day) => {
            const done = marked.has(day)
            return (
              <Button
                key={day}
                variant={done ? "default" : "outline"}
                aria-pressed={done}
                aria-current={day === today ? "date" : undefined}
                aria-label={`${habit.name}, ${dayLabel(
                  day,
                  // The year only where it is not this one's.
                  day.slice(0, 4) === today.slice(0, 4)
                    ? "EEE, d MMMM"
                    : "EEE, d MMMM yyyy"
                )}`}
                // focusableWhenDisabled: focus stays while the day is saved.
                disabled={saving.has(day)}
                focusableWhenDisabled
                onClick={() => onToggle(day, !done)}
                className="h-14 min-w-0 flex-col gap-0.5 px-0"
              >
                {/* Today is not ringed: a ring reads as keyboard focus. */}
                <span
                  className={cn(
                    "text-xs",
                    day === today && "font-bold underline underline-offset-4"
                  )}
                >
                  {dayLabel(day, "EEE")}
                </span>
                {/* The date stays in sight; the check or spinner joins it. */}
                <span className="flex items-center gap-0.5 text-sm">
                  {dayLabel(day, "d")}
                  {saving.has(day) ? (
                    <Spinner role={undefined} aria-hidden="true" />
                  ) : (
                    done && <CheckIcon aria-hidden="true" />
                  )}
                </span>
              </Button>
            )
          })}
        </div>
      </CardContent>
    </Card>
  )
}
