import {
  ArchiveIcon,
  CheckIcon,
  FlameIcon,
  MinusIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import type { Habit } from "@/features/habits/api"
import { HabitBadge } from "@/features/habits/habit-look"
import {
  countOn,
  frequencyText,
  isDone,
  isScheduled,
  weekDone,
  weekOf,
  weekTarget,
  WEEKDAYS,
} from "@/features/habits/schedule"
import { streakLength } from "@/features/habits/streak"

const GROUPS = [
  { value: "morning", title: "Morning" },
  { value: "evening", title: "Evening" },
  { value: "anytime", title: "Anytime" },
] as const

type RowProps = {
  habit: Habit
  today: string
  saving: boolean
  /** Adds a mark (true) or takes one back (false). */
  onToggle(done: boolean): void
  onEdit(): void
  onArchive(): void
  onDelete(): void
}

/** The week's days of the habit as dots: done, due, or a day off. */
function WeekDots({ habit, today }: { habit: Habit; today: string }) {
  return (
    <span aria-hidden="true" className="flex gap-1">
      {weekOf(today).map((day, i) => (
        <span
          key={day}
          title={WEEKDAYS[i].short}
          className={cn(
            "size-1.5 rounded-full",
            isDone(habit, day)
              ? "bg-primary"
              : isScheduled(habit, day)
                ? "bg-muted-foreground/40"
                : "bg-transparent ring-1 ring-muted-foreground/30"
          )}
        />
      ))}
    </span>
  )
}

/**
 * A quantity habit's today (#263): one less, the count against the target,
 * one more. One more stops at the target, as the server does.
 */
function Counter({
  habit,
  count,
  saving,
  onToggle,
}: {
  habit: Habit
  count: number
  saving: boolean
  onToggle(done: boolean): void
}) {
  const done = count >= habit.target
  return (
    <div
      role="group"
      aria-label={`Today: ${habit.name}`}
      className="flex items-center gap-1"
    >
      <Button
        variant="outline"
        size="icon"
        className="size-11 rounded-full"
        aria-label={`One less today: ${habit.name}`}
        data-mark="less"
        disabled={saving || count === 0}
        focusableWhenDisabled
        onClick={() => onToggle(false)}
      >
        <MinusIcon aria-hidden="true" />
      </Button>
      <span className="min-w-12 text-center text-sm font-medium tabular-nums">
        <span aria-hidden="true">{`${count}/${habit.target}`}</span>
        <span className="sr-only">{`${count} of ${habit.target} today`}</span>
      </span>
      <Button
        variant={done ? "default" : "outline"}
        size="icon"
        className="size-11 rounded-full"
        aria-label={`One more today: ${habit.name}`}
        data-mark="more"
        disabled={saving || done}
        focusableWhenDisabled
        onClick={() => onToggle(true)}
      >
        {saving ? (
          <Spinner aria-hidden="true" />
        ) : done ? (
          <CheckIcon aria-hidden="true" />
        ) : (
          <PlusIcon aria-hidden="true" />
        )}
      </Button>
    </div>
  )
}

function HabitRow({
  habit,
  today,
  saving,
  onToggle,
  onEdit,
  onArchive,
  onDelete,
}: RowProps) {
  const done = isDone(habit, today)
  const weekly = habit.frequency_type === "weekly_count"
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card p-3">
      <HabitBadge color={habit.color} icon={habit.icon} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h3 className="truncate font-medium">{habit.name}</h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{frequencyText(habit)}</span>
          {weekly && (
            <span className="tabular-nums">
              {`${weekDone(habit, today)} of ${weekTarget(habit)} this week`}
            </span>
          )}
          <span className="flex items-center gap-1 tabular-nums">
            <FlameIcon aria-hidden="true" className="size-3.5" />
            <span className="sr-only">Current streak:</span>
            {streakLength(habit.current_streak, habit.streak_unit)}
          </span>
          <WeekDots habit={habit} today={today} />
        </p>
      </div>
      {habit.target > 1 ? (
        <Counter
          habit={habit}
          count={countOn(habit, today)}
          saving={saving}
          onToggle={onToggle}
        />
      ) : (
        <Button
          variant={done ? "default" : "outline"}
          size="icon"
          className="size-11 rounded-full"
          aria-pressed={done}
          aria-label={`Done today: ${habit.name}`}
          data-mark="toggle"
          disabled={saving}
          focusableWhenDisabled
          onClick={() => onToggle(!done)}
        >
          {saving ? (
            <Spinner aria-hidden="true" />
          ) : (
            <CheckIcon
              aria-hidden="true"
              className={cn(!done && "opacity-40")}
            />
          )}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="size-11"
              aria-label={`Actions for ${habit.name}`}
            />
          }
        >
          <MoreHorizontalIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="touch-targets min-w-40">
          <DropdownMenuItem onClick={onEdit}>
            <PencilIcon aria-hidden="true" />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onArchive}>
            <ArchiveIcon aria-hidden="true" />
            Archive
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash2Icon aria-hidden="true" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

type TodayTabProps = {
  habits: Habit[]
  today: string
  /** Whether the habit's today is being saved. */
  saving(habit: Habit): boolean
  /** Adds a mark to today (true) or takes one back (false). */
  onToggle(habit: Habit, done: boolean): void
  onEdit(habit: Habit): void
  onArchive(habit: Habit): void
  onDelete(habit: Habit): void
}

/**
 * Today (#263): the habits due today by time of day, with the day's
 * progress, and the ones not due today below them.
 */
export function TodayTab({
  habits,
  today,
  saving,
  onToggle,
  onEdit,
  onArchive,
  onDelete,
}: TodayTabProps) {
  const due = habits.filter((habit) => isScheduled(habit, today))
  const notToday = habits.filter((habit) => !isScheduled(habit, today))
  const done = due.filter((habit) => isDone(habit, today)).length

  const row = (habit: Habit) => (
    <li key={habit.id} data-habit={habit.id}>
      <HabitRow
        habit={habit}
        today={today}
        saving={saving(habit)}
        onToggle={(value) => onToggle(habit, value)}
        onEdit={() => onEdit(habit)}
        onArchive={() => onArchive(habit)}
        onDelete={() => onDelete(habit)}
      />
    </li>
  )

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {due.length > 0 && (
        <Progress
          value={done}
          max={due.length}
          aria-label="Habits done today"
          getAriaValueText={() => `${done} of ${due.length} done today`}
        >
          <p className="text-sm font-medium tabular-nums">
            {`${done} of ${due.length} done today`}
          </p>
        </Progress>
      )}
      {GROUPS.map(({ value, title }) => {
        const group = due.filter((habit) => habit.time_of_day === value)
        if (group.length === 0) return null
        return (
          <section key={value} aria-labelledby={`habits-${value}`}>
            <h2
              id={`habits-${value}`}
              className="mb-2 text-sm font-medium text-muted-foreground"
            >
              {title}
            </h2>
            <ul className="flex flex-col gap-2">{group.map(row)}</ul>
          </section>
        )
      })}
      {notToday.length > 0 && (
        <section aria-labelledby="habits-not-today">
          <h2
            id="habits-not-today"
            className="mb-2 text-sm font-medium text-muted-foreground"
          >
            Not today
          </h2>
          <ul className="flex flex-col gap-2 opacity-70">
            {notToday.map(row)}
          </ul>
        </section>
      )}
    </div>
  )
}
