import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core"
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { cn } from "cn"
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  FlameIcon,
  GripVerticalIcon,
  MinusIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  TrophyIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { dayLabel, today as todayIn } from "@/features/calendar/dates"
import type { Habit } from "@/features/habits/api"
import { HabitBadge } from "@/features/habits/habit-look"
import {
  countOn,
  frequencyText,
  isDone,
  isScheduled,
  weekDone,
  weekTarget,
} from "@/features/habits/schedule"
import { streakLength } from "@/features/habits/streak"
import { HANDLE_CLASS } from "@/components/drag-handle"

/** "Mon, 7 December", with the year where it is not today's. */
function dayName(day: string, today: string) {
  return dayLabel(
    day,
    day.slice(0, 4) === today.slice(0, 4) ? "EEE, d MMMM" : "EEE, d MMMM yyyy"
  )
}

/**
 * A quantity habit's day (#263): its count, with a menu to add a mark or
 * take one back. One more stops at the target, as the server does.
 */
function CountCell({
  count,
  target,
  label,
  today,
  saving,
  className,
  onToggle,
}: {
  count: number
  target: number
  label: string
  today: boolean
  saving: boolean
  className: string
  onToggle(add: boolean): void
}) {
  const done = count >= target
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant={done ? "default" : "outline"}
            size="icon"
            aria-current={today ? "date" : undefined}
            aria-label={`${label}, ${count} of ${target}`}
            disabled={saving}
            focusableWhenDisabled
            className={cn(className, "text-xs tabular-nums")}
          />
        }
      >
        {saving ? (
          <Spinner role={undefined} aria-hidden="true" />
        ) : done ? (
          <CheckIcon aria-hidden="true" />
        ) : (
          count > 0 && <span aria-hidden="true">{count}</span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="min-w-36">
        <DropdownMenuGroup>
          <DropdownMenuItem disabled={done} onClick={() => onToggle(true)}>
            <PlusIcon aria-hidden="true" />
            One more
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={count === 0}
            onClick={() => onToggle(false)}
          >
            <MinusIcon aria-hidden="true" />
            One less
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type RowProps = {
  habit: Habit
  days: string[]
  today: string
  first: boolean
  last: boolean
  saving(day: string): boolean
  /** Adds a mark to the day (true) or takes one back (false). */
  onToggle(day: string, done: boolean): void
  onMove(by: -1 | 1): void
  onEdit(): void
  onArchive(): void
  onDelete(): void
}

/**
 * A habit's row: a handle to drag it (the keyboard too: Space or Enter
 * picks it up, arrows move it, Space drops, Escape cancels), a toggle for
 * each day of the week up to today, the week's progress and its menu.
 */
function HabitRow({
  habit,
  days,
  today,
  first,
  last,
  saving,
  onToggle,
  onMove,
  onEdit,
  onArchive,
  onDelete,
}: RowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: habit.id })
  const done = weekDone(habit, days[0])
  const target = weekTarget(habit)
  return (
    <tr
      ref={setNodeRef}
      data-habit={habit.id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "border-b bg-background last:border-b-0",
        isDragging && "relative z-10 opacity-60 shadow-md"
      )}
    >
      <th scope="row" className="py-2 pr-3 text-left font-normal">
        <div className="flex items-center gap-2">
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={`Move ${habit.name}`}
            className={cn(HANDLE_CLASS, "size-8 touch-none")}
          >
            <GripVerticalIcon aria-hidden="true" className="size-4" />
          </button>
          <HabitBadge
            color={habit.color}
            icon={habit.icon}
            className="size-7 [&_svg]:size-3.5"
          />
          <div className="flex min-w-0 flex-col">
            <span className="max-w-48 truncate font-medium">{habit.name}</span>
            {habit.description && (
              <span className="max-w-48 truncate text-xs text-muted-foreground">
                {habit.description}
              </span>
            )}
            <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              {frequencyText(habit)}
              <span aria-hidden="true">·</span>
              <FlameIcon aria-hidden="true" className="size-3" />
              <span className="sr-only">Current streak:</span>
              {streakLength(habit.current_streak, habit.streak_unit)}
              <span aria-hidden="true">·</span>
              <TrophyIcon aria-hidden="true" className="size-3" />
              <span className="sr-only">Longest streak:</span>
              {streakLength(habit.longest_streak, habit.streak_unit)}
            </span>
          </div>
        </div>
      </th>
      {days.map((day) => {
        const name = `${habit.name}, ${dayName(day, today)}`
        if (day > today) {
          return (
            <td key={day} className="text-center text-muted-foreground">
              <span aria-hidden="true">·</span>
              <span className="sr-only">{`${name}, not yet`}</span>
            </td>
          )
        }
        const marked = isDone(habit, day)
        const due = isScheduled(habit, day)
        const label = due ? name : `${name}, day off`
        const look = cn(
          "size-9",
          !due && !marked && "border-dashed text-muted-foreground"
        )
        if (habit.target > 1) {
          return (
            <td key={day} className="p-0.5 text-center">
              <CountCell
                count={countOn(habit, day)}
                target={habit.target}
                label={label}
                today={day === today}
                saving={saving(day)}
                className={look}
                onToggle={(add) => onToggle(day, add)}
              />
            </td>
          )
        }
        return (
          <td key={day} className="p-0.5 text-center">
            <Button
              variant={marked ? "default" : "outline"}
              size="icon"
              aria-pressed={marked}
              aria-current={day === today ? "date" : undefined}
              aria-label={label}
              // focusableWhenDisabled: focus stays while the day is saved.
              disabled={saving(day)}
              focusableWhenDisabled
              onClick={() => onToggle(day, !marked)}
              className={look}
            >
              {saving(day) ? (
                <Spinner role={undefined} aria-hidden="true" />
              ) : (
                marked && <CheckIcon aria-hidden="true" />
              )}
            </Button>
          </td>
        )
      })}
      <td className="px-2 text-center text-sm tabular-nums">
        <span aria-hidden="true">{`${done}/${target}`}</span>
        <span className="sr-only">{`${done} of ${target} this week`}</span>
        {/* Hidden: the text above says the same. Full at the target, which
            a weekly habit may pass. */}
        <Progress
          aria-hidden="true"
          value={Math.min(100, (done / target) * 100)}
          className="mt-1 w-12"
        />
      </td>
      <td className="pl-1 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Actions for ${habit.name}`}
              />
            }
          >
            <MoreHorizontalIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuItem onClick={onEdit}>
              <PencilIcon aria-hidden="true" />
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem disabled={first} onClick={() => onMove(-1)}>
              <ArrowUpIcon aria-hidden="true" />
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem disabled={last} onClick={() => onMove(1)}>
              <ArrowDownIcon aria-hidden="true" />
              Move down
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
      </td>
    </tr>
  )
}

type WeekTabProps = {
  habits: Habit[]
  /** The user's timezone, where a habit's first day is. */
  tz: string
  /** Monday to Sunday of the week shown. */
  days: string[]
  today: string
  saving(habit: Habit, day: string): boolean
  onToggle(habit: Habit, day: string, done: boolean): void
  /**
   * The habits' ids in their new order; byMenu when Move up or Move down
   * moved it, which dnd-kit does not announce.
   */
  onOrder(ids: number[], moved: Habit, byMenu: boolean): void
  onEdit(habit: Habit): void
  onArchive(habit: Habit): void
  onDelete(habit: Habit): void
}

/**
 * Week (#263): the habits by the days of a week, Monday to Sunday, with
 * each habit's progress that week and the habits done each day. Rows are
 * put in order by dragging, or with Move up and Move down.
 */
export function WeekTab({
  habits,
  tz,
  days,
  today,
  saving,
  onToggle,
  onOrder,
  onEdit,
  onArchive,
  onDelete,
}: WeekTabProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )
  const ids = habits.map((habit) => habit.id)
  const byId = new Map(habits.map((habit) => [habit.id, habit]))

  function move(habit: Habit, to: number, byMenu: boolean) {
    const from = ids.indexOf(habit.id)
    if (to < 0 || to >= ids.length || to === from) return
    onOrder(arrayMove(ids, from, to), habit, byMenu)
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    const habit = byId.get(Number(active.id))
    if (!habit || !over) return
    move(habit, ids.indexOf(Number(over.id)), false)
  }

  const nameOf = (id: UniqueIdentifier) =>
    `"${byId.get(Number(id))?.name ?? "habit"}"`
  const placeOf = (id: UniqueIdentifier) =>
    `place ${ids.indexOf(Number(id)) + 1} of ${ids.length}`
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Picked up ${nameOf(active.id)} at ${placeOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} is at ${placeOf(over.id)}.` : "",
    onDragEnd: ({ active, over }) =>
      over
        ? `Dropped ${nameOf(active.id)} at ${placeOf(over.id)}.`
        : `${nameOf(active.id)} stays where it was.`,
    onDragCancel: ({ active }) =>
      `Moving ${nameOf(active.id)} was cancelled; it stays where it was.`,
  }

  // Done among due, as each row's week counts it: a mark on a day off
  // would make "1/0".
  const doneOn = (day: string) =>
    habits.filter((habit) => due(habit, day) && isDone(habit, day)).length
  // A habit counts from the day it was made: an older week shows no misses
  // that were not possible.
  const due = (habit: Habit, day: string) =>
    isScheduled(habit, day) && day >= todayIn(tz, new Date(habit.created_at))
  const dueOn = (day: string) =>
    habits.filter((habit) => due(habit, day)).length

  return (
    <div className="max-w-4xl overflow-x-auto">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
        accessibility={{ announcements }}
      >
        <table aria-label="Habits by day" className="w-full border-collapse">
          <thead>
            <tr className="border-b text-xs text-muted-foreground">
              <th scope="col" className="py-2 pr-3 text-left font-medium">
                Habit
              </th>
              {days.map((day) => (
                <th
                  key={day}
                  scope="col"
                  aria-current={day === today ? "date" : undefined}
                  className={cn(
                    "w-10 px-0.5 font-medium",
                    day === today &&
                      "text-foreground underline underline-offset-4"
                  )}
                >
                  <abbr title={dayName(day, today)} className="no-underline">
                    <span className="block">{dayLabel(day, "EEE")}</span>
                    <span className="block text-sm">{dayLabel(day, "d")}</span>
                  </abbr>
                </th>
              ))}
              <th scope="col" className="px-2 font-medium">
                Week
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <tbody>
              {habits.map((habit, index) => (
                <HabitRow
                  key={habit.id}
                  habit={habit}
                  days={days}
                  today={today}
                  first={index === 0}
                  last={index === habits.length - 1}
                  saving={(day) => saving(habit, day)}
                  onToggle={(day, done) => onToggle(habit, day, done)}
                  onMove={(by) => move(habit, index + by, true)}
                  onEdit={() => onEdit(habit)}
                  onArchive={() => onArchive(habit)}
                  onDelete={() => onDelete(habit)}
                />
              ))}
            </tbody>
          </SortableContext>
          <tfoot>
            <tr className="border-t text-xs text-muted-foreground">
              <th scope="row" className="py-2 pr-3 text-left font-medium">
                Done
              </th>
              {days.map((day) => (
                <td key={day} className="text-center tabular-nums">
                  {day <= today && (
                    <>
                      <span aria-hidden="true">{`${doneOn(day)}/${dueOn(day)}`}</span>
                      <span className="sr-only">{`${doneOn(day)} of ${dueOn(day)} done`}</span>
                    </>
                  )}
                </td>
              ))}
              <td />
              <td />
            </tr>
          </tfoot>
        </table>
      </DndContext>
    </div>
  )
}
