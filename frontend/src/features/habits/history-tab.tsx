import { CheckIcon, FlameIcon, PlusIcon, TrophyIcon } from "lucide-react"
import { useState } from "react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { addDaysTo, dayLabel, rangeTitle } from "@/features/calendar/dates"
import type { Habit, HabitHistoryPage } from "@/features/habits/api"
import { COLORS, HabitBadge } from "@/features/habits/habit-look"
import {
  countOn,
  frequencyText,
  isScheduled,
  weekOf,
  WEEKDAYS,
} from "@/features/habits/schedule"
import { streakLength } from "@/features/habits/streak"

type HabitHistory = HabitHistoryPage["habits"][number]

/**
 * How full a day's cell is: 0 with no marks, 4 once the marks reach the
 * target, and 1 to 3 on the way, for a quantity habit (#263).
 */
export function levelOf(count: number, target: number): number {
  if (count <= 0) return 0
  if (count >= target) return 4
  return Math.min(3, 1 + Math.floor((count / target) * 3))
}

// Static classes, so Tailwind keeps them.
const LEVEL_OPACITY = ["", "opacity-30", "opacity-55", "opacity-80", ""]

/** The Mondays of the weeks from start to end. */
function mondaysOf(start: string, end: string): string[] {
  const mondays = []
  for (let monday = weekOf(start)[0]; monday <= end;) {
    mondays.push(monday)
    monday = addDaysTo(monday, 7)
  }
  return mondays
}

/** "5 of 8", "Done" or "Not done", of a day with `count` marks. */
function dayText(habit: Habit, count: number): string {
  if (habit.target > 1) return `${count} of ${habit.target}`
  return count > 0 ? "Done" : "Not done"
}

type Days = { count(day: string): number; start: string; end: string }

/**
 * The period as a heatmap, a column a week and a row a weekday, in the
 * habit's colour. Its text is the table's: the map is a picture of it,
 * named with how many days were done.
 */
function HeatMap({ habit, days }: { habit: Habit; days: Days }) {
  const swatch =
    COLORS.find((item) => item.value === habit.color)?.swatch ?? "bg-primary"
  const mondays = mondaysOf(days.start, days.end)
  const done = mondays
    .flatMap(weekOf)
    .filter(
      (day) =>
        day >= days.start && day <= days.end && days.count(day) >= habit.target
    ).length
  const cells = mondays.flatMap((monday) =>
    weekOf(monday).map((day) => {
      if (day < days.start || day > days.end) {
        return <span key={day} />
      }
      const count = days.count(day)
      const level = levelOf(count, habit.target)
      return (
        <span
          key={day}
          title={`${dayLabel(day, "EEE d MMM")}: ${dayText(habit, count)}`}
          data-level={level}
          className={cn(
            "size-3 rounded-[3px]",
            level > 0
              ? cn(swatch, LEVEL_OPACITY[level])
              : isScheduled(habit, day)
                ? "bg-muted"
                : "ring-1 ring-muted ring-inset"
          )}
        />
      )
    })
  )
  return (
    <div className="flex flex-col gap-2">
      <div
        role="img"
        aria-label={`${habit.name}: done on ${done} ${done === 1 ? "day" : "days"} from ${rangeTitle(days.start, days.end)}`}
        className="flex gap-1.5 overflow-x-auto"
      >
        <div
          aria-hidden="true"
          className="grid grid-rows-7 gap-[3px] text-[10px] leading-3 text-muted-foreground"
        >
          {WEEKDAYS.map((weekday, i) => (
            <span key={weekday.short}>{i % 2 === 0 ? weekday.short : ""}</span>
          ))}
        </div>
        <div className="grid grid-flow-col grid-rows-7 gap-[3px]">{cells}</div>
      </div>
      <Legend swatch={swatch} counter={habit.target > 1} />
    </div>
  )
}

/** What the cells mean: a day off, none, partly (a quantity habit), done. */
function Legend({ swatch, counter }: { swatch: string; counter: boolean }) {
  const item = (label: string, className: string) => (
    <span className="flex items-center gap-1">
      <span
        aria-hidden="true"
        className={cn("size-3 rounded-[3px]", className)}
      />
      {label}
    </span>
  )
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {item("Day off", "ring-1 ring-muted ring-inset")}
      {item("Not done", "bg-muted")}
      {counter && item("Part done", cn(swatch, LEVEL_OPACITY[2]))}
      {item("Done", swatch)}
    </p>
  )
}

/** The same days as a table, a row a week, newest first, in words. */
function HistoryTable({ habit, days }: { habit: Habit; days: Days }) {
  const mondays = mondaysOf(days.start, days.end).reverse()
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs tabular-nums">
        <caption className="sr-only">{`${habit.name}, by week`}</caption>
        <thead>
          <tr className="text-muted-foreground">
            <th scope="col" className="py-1 pr-2 text-left font-medium">
              Week of
            </th>
            {WEEKDAYS.map((weekday) => (
              <th key={weekday.short} scope="col" className="px-1 font-medium">
                <abbr title={weekday.long} className="no-underline">
                  {weekday.short}
                </abbr>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {mondays.map((monday) => (
            <tr key={monday} className="border-t">
              <th scope="row" className="py-1 pr-2 text-left font-normal">
                {dayLabel(monday, "d MMM")}
              </th>
              {weekOf(monday).map((day) => (
                <td key={day} className="px-1 text-center">
                  <DayCell habit={habit} day={day} days={days} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function DayCell({
  habit,
  day,
  days,
}: {
  habit: Habit
  day: string
  days: Days
}) {
  if (day < days.start || day > days.end) return null
  const count = days.count(day)
  if (count === 0 && !isScheduled(habit, day)) {
    return <span className="text-muted-foreground">Off</span>
  }
  if (habit.target > 1) return <>{`${count}/${habit.target}`}</>
  return count > 0 ? (
    <>
      <CheckIcon aria-hidden="true" className="mx-auto size-3.5" />
      <span className="sr-only">Done</span>
    </>
  ) : (
    <>
      <span aria-hidden="true" className="text-muted-foreground">
        –
      </span>
      <span className="sr-only">Not done</span>
    </>
  )
}

/** "80% of the last 30 days", or why there is no figure yet. */
function rateText(history: HabitHistory | undefined): string {
  if (!history || history.due_30d === 0)
    return "Nothing due in the last 30 days yet"
  const percent = Math.round((history.done_30d / history.due_30d) * 100)
  return `${percent}% of the last 30 days`
}

type CardProps = {
  habit: Habit
  history: HabitHistory | undefined
  page: HabitHistoryPage
  today: string
  table: boolean
  saving: boolean
  onPlusOne(): void
}

function HabitCard({
  habit,
  history,
  page,
  today,
  table,
  saving,
  onPlusOne,
}: CardProps) {
  const counts = new Map(history?.days.map((day) => [day.date, day.count]))
  const days: Days = {
    count: (day) => counts.get(day) ?? 0,
    start: page.start,
    end: page.end,
  }
  const count = countOn(habit, today)
  const titleId = `history-${habit.id}`
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-3 rounded-lg border bg-card p-3"
    >
      <div className="flex items-center gap-3">
        <HabitBadge color={habit.color} icon={habit.icon} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 id={titleId} className="truncate font-medium">
            {habit.name}
          </h3>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{frequencyText(habit)}</span>
            <span className="tabular-nums">
              {rateText(history)}
              {history && history.due_30d > 0 && (
                <span className="sr-only">{`: ${history.done_30d} of ${history.due_30d}`}</span>
              )}
            </span>
            <span className="flex items-center gap-1 tabular-nums">
              <FlameIcon aria-hidden="true" className="size-3.5" />
              <span className="sr-only">Current streak:</span>
              {streakLength(habit.current_streak, habit.streak_unit)}
            </span>
            <span className="flex items-center gap-1 tabular-nums">
              <TrophyIcon aria-hidden="true" className="size-3.5" />
              <span className="sr-only">Longest streak:</span>
              {streakLength(habit.longest_streak, habit.streak_unit)}
            </span>
          </p>
        </div>
        {habit.target > 1 && (
          <div className="flex items-center gap-2">
            <span className="text-sm tabular-nums">
              <span aria-hidden="true">{`${count}/${habit.target}`}</span>
              <span className="sr-only">{`${count} of ${habit.target} today`}</span>
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-11 min-w-11"
              aria-label={`One more today: ${habit.name}`}
              data-mark="more"
              disabled={saving || count >= habit.target}
              focusableWhenDisabled
              onClick={onPlusOne}
            >
              {saving ? (
                <Spinner aria-hidden="true" />
              ) : (
                <PlusIcon aria-hidden="true" />
              )}
              1
            </Button>
          </div>
        )}
      </div>
      {table ? (
        <HistoryTable habit={habit} days={days} />
      ) : (
        <HeatMap habit={habit} days={days} />
      )}
    </section>
  )
}

type HistoryTabProps = {
  habits: Habit[]
  page: HabitHistoryPage
  today: string
  /** Whether the habit's today is being saved. */
  saving(habit: Habit): boolean
  /** One more mark today, for a quantity habit. */
  onPlusOne(habit: Habit): void
}

/**
 * History (#263): each habit's last 20 weeks as a heatmap, or as a table
 * in words, with how much of its last 30 days it kept and its streaks; a
 * quantity habit gets one more mark for today here too.
 */
export function HistoryTab({
  habits,
  page,
  today,
  saving,
  onPlusOne,
}: HistoryTabProps) {
  const [table, setTable] = useState(false)
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {rangeTitle(page.start, page.end)}
        </p>
        <ToggleGroup
          aria-label="Show history as"
          variant="outline"
          size="sm"
          value={[table ? "table" : "map"]}
          onValueChange={(values: string[]) => {
            if (values[0]) setTable(values[0] === "table")
          }}
        >
          <ToggleGroupItem value="map">Map</ToggleGroupItem>
          <ToggleGroupItem value="table">Table</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <ul className="flex flex-col gap-3">
        {habits.map((habit) => (
          <li key={habit.id} data-habit={habit.id}>
            <HabitCard
              habit={habit}
              history={page.habits.find((item) => item.habit_id === habit.id)}
              page={page}
              today={today}
              table={table}
              saving={saving(habit)}
              onPlusOne={() => onPlusOne(habit)}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}
