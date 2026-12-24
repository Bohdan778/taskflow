import {
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  HistoryIcon,
  ListChecksIcon,
  PlusIcon,
  RepeatIcon,
  XIcon,
} from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState, type RefObject } from "react"
import { useSearchParams } from "react-router"

import { QueryState } from "@/components/query-state"
import { EmptyState, LoadingState } from "@/components/states"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formErrorFrom } from "@/features/auth/validation"
import { useSettings } from "@/features/calendar/api"
import {
  addDaysTo,
  dayStart,
  parseDay,
  rangeTitle,
  today as todayIn,
} from "@/features/calendar/dates"
import {
  habitListKey,
  habitsKey,
  useArchiveHabit,
  useHabitHistory,
  useHabits,
  useOrderHabits,
  usePendingMarks,
  useSetMark,
  type Habit,
  type MarkSaved,
} from "@/features/habits/api"
import { ArchivedHabits } from "@/features/habits/archived-habits"
import { HistoryTab } from "@/features/habits/history-tab"
import { countOn, weekOf } from "@/features/habits/schedule"
import { TodayTab } from "@/features/habits/today-tab"
import { WeekTab } from "@/features/habits/week-tab"
import { UndoToast, type Undoable } from "@/features/habits/undo-toast"
import { DeleteHabitDialog, HabitDialog } from "@/features/habits/habit-dialog"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"

type Failure = { title: string; message: string }

/** The tabs of /habits (#263): `?tab=week` or `?tab=history`, Today by default. */
type Tab = "today" | "week" | "history"
const TABS: Tab[] = ["today", "week", "history"]

function markErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return "This habit no longer exists."
    // A future day (the browser's clock ahead of the server's): trying
    // again fails the same way, and the server's message says why.
    if (error.status === 400) return describeError(error)
  }
  return formErrorFrom(error)
}

function HabitsSkeleton() {
  return (
    <LoadingState label="Loading habits">
      <div className="flex flex-col gap-4">
        {[0, 1].map((key) => (
          <Skeleton key={key} className="h-44 w-full" />
        ))}
      </div>
    </LoadingState>
  )
}

/**
 * Today in tz, which moves on at midnight there while the page stays open:
 * a day marked just after midnight is the new one. Then the habits and
 * their streaks reload, as the server's current streaks count up to today.
 */
function useToday(tz: string): string {
  const today = todayIn(tz)
  const [, rerender] = useState(0)
  const queryClient = useQueryClient()
  const shown = useRef(today)

  useEffect(() => {
    // A timer runs late in a background tab, never early: if it still finds
    // the old day, it is set again.
    const delay = dayStart(addDaysTo(today, 1), tz).getTime() - Date.now()
    const timer = setTimeout(() => rerender((n) => n + 1), Math.max(delay, 0))
    return () => clearTimeout(timer)
  })

  useEffect(() => {
    if (shown.current === today) return
    shown.current = today
    void queryClient.invalidateQueries({ queryKey: habitsKey })
  }, [today, queryClient])

  return today
}

/**
 * The habits, on Today or on Week: the week, Monday to Sunday, of `?to=`
 * (this week by default: a later or broken day shows it too), and the way
 * to other weeks.
 */
function Habits({
  tz,
  tab,
  heading,
  announce,
  onEdit,
}: {
  tz: string
  tab: Tab
  heading: RefObject<HTMLElement | null>
  announce(text: string): void
  onEdit(habit: Habit): void
}) {
  const habits = useHabits()
  const history = useHabitHistory(tab === "history")
  const queryClient = useQueryClient()
  const [deleting, setDeleting] = useState<Habit | null>(null)
  const setMark = useSetMark()
  const pending = usePendingMarks()
  const [failure, setFailure] = useState<Failure | null>(null)
  const [undoable, setUndoable] = useState<Undoable | null>(null)
  const undoCount = useRef(0)
  const [params, setParams] = useSearchParams()
  const today = useToday(tz)
  const asked = parseDay(params.get("to"), tz)
  const week = weekOf(asked < today ? asked : today)
  const thisWeek = week.includes(today)
  const archive = useArchiveHabit()
  const order = useOrderHabits()

  function show(day: string) {
    // This week is left out of the URL, so a bookmark keeps up with the
    // days; another is kept as its Monday.
    const monday = weekOf(day)[0]
    setParams(
      monday < weekOf(today)[0] ? { tab: "week", to: monday } : { tab: "week" }
    )
  }

  /** Focus on a row that goes would fall to <body>. */
  function keepFocus(habit: Habit) {
    const focused = document.activeElement
    if (
      focused === document.body ||
      focused?.closest(`[data-habit="${habit.id}"]`)
    ) {
      heading.current?.focus()
    }
  }

  /**
   * Archived at once, with an Undo that restores the habit to its place:
   * its marks and streaks stay, and the archive under Week lists it.
   */
  function archiveHabit(habit: Habit) {
    setFailure(null)
    setUndoable(null)
    const place = queryClient
      .getQueryData<Habit[]>(habitListKey)
      ?.findIndex((item) => item.id === habit.id)
    archive
      .mutateAsync({ id: habit.id, archived: true })
      .then(() => {
        keepFocus(habit)
        const text = `Archived "${habit.name}"`
        announce(text)
        undoCount.current += 1
        setUndoable({
          id: undoCount.current,
          text,
          undo: (refocus) => {
            void restore(habit, place).then((restored) => {
              if (restored) announce(`Undone: ${text}`)
            })
            if (refocus) heading.current?.focus()
          },
        })
      })
      .catch((error: unknown) => {
        setFailure({
          title: `Could not archive "${habit.name}"`,
          message: markErrorMessage(error),
        })
      })
  }

  /**
   * Back in the list, last, or at `place` (its index before it was
   * archived) among the habits as they are now: a move made since stays.
   */
  function restore(habit: Habit, place?: number) {
    setFailure(null)
    return archive
      .mutateAsync({ id: habit.id, archived: false })
      .then(() => {
        const now = queryClient
          .getQueryData<Habit[]>(habitListKey)
          ?.map((item) => item.id)
          .filter((id) => id !== habit.id)
        if (now && place !== undefined && place >= 0 && place < now.length) {
          now.splice(place, 0, habit.id)
          // A habit added or archived elsewhere meanwhile makes the order
          // stale: the 409 leaves this one last, which is no failure.
          order.mutateAsync(now).catch(() => {})
        }
        return true
      })
      .catch((error: unknown) => {
        setFailure({
          title: `Could not restore "${habit.name}"`,
          message: markErrorMessage(error),
        })
        return false
      })
  }

  function reorder(ids: number[], moved: Habit, byMenu: boolean) {
    setFailure(null)
    // mutateAsync: mutate's own callbacks run only for the latest of
    // several moves sent at once, and an earlier one's failure would go
    // unsaid.
    order
      .mutateAsync(ids)
      .then(() => {
        if (byMenu) {
          announce(
            `Moved "${moved.name}" to place ${ids.indexOf(moved.id) + 1} of ${ids.length}`
          )
        }
      })
      .catch((error: unknown) => {
        const stale =
          error instanceof ApiError && error.code === "habit_order_stale"
        setFailure({
          title: `Could not move "${moved.name}"`,
          message: stale
            ? "The habits changed elsewhere. Their order is reloaded; try again."
            : formErrorFrom(error),
        })
      })
  }

  /**
   * Today's mark of the habit, set or cancelled at once, with an Undo
   * instead of a confirmation; Undo does the opposite the same way.
   */
  function toggleToday(habit: Habit, done: boolean) {
    const counter = habit.target > 1
    // Said, and Undo offered, once the mark is saved: a failed one has its
    // alert, and an Undo sent while the mark is still on its way could
    // reach the server first and be undone by it.
    setUndoable(null)
    void toggle(habit, today, done).then((saved) => {
      if (!saved) return
      // The count the server keeps, which the list now has: another device
      // may have marked the day too.
      const now = queryClient
        .getQueryData<Habit[]>(habitListKey)
        ?.find((item) => item.id === habit.id)
      const count = countOn(now ?? habit, today)
      const tally = `"${habit.name}": ${count} of ${habit.target} today`
      if (counter && saved.already) {
        // Refused: nothing changed, so nothing to undo.
        announce(`Nothing changed. ${tally}`)
        return
      }
      const text = counter
        ? tally
        : done
          ? `"${habit.name}" done`
          : `"${habit.name}" not done`
      announce(text)
      undoCount.current += 1
      setUndoable({
        id: undoCount.current,
        text,
        undo: (refocus) => {
          void toggle(habit, today, !done).then((undone) => {
            if (undone) announce(`Undone: ${text}`)
          })
          // Back to the button that made the mark, or the heading if the
          // habit is gone: focus on the removed toast would fall to <body>.
          if (refocus) {
            const button = counter ? (done ? "more" : "less") : "toggle"
            const mark = document.querySelector<HTMLElement>(
              `[data-habit="${habit.id}"] [data-mark="${button}"]`
            )
            ;(mark ?? heading.current)?.focus()
          }
        },
      })
    })
  }

  /** Saves the day's mark; what came of it once the server has it. */
  function toggle(habit: Habit, day: string, done: boolean) {
    setFailure(null)
    // mutateAsync: mutate's own callbacks run only for the latest of several
    // days saved at once.
    return setMark
      .mutateAsync({ habitId: habit.id, day, done })
      .then((saved): MarkSaved | null => saved)
      .catch((error: unknown) => {
        const gone = error instanceof ApiError && error.status === 404
        // Deleted here while the day was saving: the user knows.
        const listed = queryClient
          .getQueryData<Habit[]>(habitListKey)
          ?.some((item) => item.id === habit.id)
        if (gone && !listed) return null
        setFailure({
          title: `Could not update "${habit.name}"`,
          message: markErrorMessage(error),
        })
        // The habit is gone and its card goes with the reload: focus in it
        // would fall to <body>. Focus the user moved elsewhere stays.
        const focused = document.activeElement
        const inCard =
          focused === document.body ||
          focused?.closest(`[data-habit="${habit.id}"]`)
        if (gone && inCard) {
          heading.current?.focus()
        }
        return null
      })
  }

  const savingDays = (habitId: number) =>
    new Set(
      pending.filter((mark) => mark.habitId === habitId).map((mark) => mark.day)
    )

  // Above the list: a habit deleted elsewhere leaves it with its error.
  const alert = failure && (
    <Alert variant="destructive" className="max-w-2xl">
      <AlertTitle>{failure.title}</AlertTitle>
      <AlertDescription>{failure.message}</AlertDescription>
      <AlertAction>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Dismiss"
          onClick={() => setFailure(null)}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </AlertAction>
    </Alert>
  )

  const view = (
    <QueryState
      query={habits}
      errorTitle="Could not load habits"
      loading={<HabitsSkeleton />}
      isEmpty={(list) => list.length === 0}
      empty={
        <EmptyState
          icon={RepeatIcon}
          title="No habits yet"
          description={
            // The archive is listed under Week only.
            tab === "today"
              ? "Add something you want to do every day. Archived habits are on the Week tab."
              : "Add something you want to do every day."
          }
        />
      }
    >
      {(list) =>
        tab === "today" ? (
          <TodayTab
            habits={list}
            today={today}
            saving={(habit) => savingDays(habit.id).has(today)}
            onToggle={toggleToday}
            onEdit={onEdit}
            onArchive={archiveHabit}
            onDelete={(habit) => {
              announce("")
              setDeleting(habit)
            }}
          />
        ) : tab === "history" ? (
          <QueryState
            query={history}
            errorTitle="Could not load the history"
            loading={<HabitsSkeleton />}
          >
            {(page) => (
              <HistoryTab
                tz={tz}
                habits={list}
                page={page}
                today={today}
                saving={(habit) => savingDays(habit.id).has(today)}
                onPlusOne={(habit) => toggleToday(habit, true)}
              />
            )}
          </QueryState>
        ) : (
          <WeekTab
            habits={list}
            tz={tz}
            days={week}
            today={today}
            saving={(habit, day) => savingDays(habit.id).has(day)}
            onToggle={(habit, day, done) => void toggle(habit, day, done)}
            onOrder={reorder}
            onEdit={onEdit}
            onArchive={archiveHabit}
            onDelete={(habit) => {
              announce("")
              setDeleting(habit)
            }}
          />
        )
      }
    </QueryState>
  )

  // Week's way to other weeks stands above the list, which may be empty
  // or failed to load, and the archive below it.
  const weekNav = tab === "week" && (
    <div className="flex max-w-4xl flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="icon"
        aria-label="Previous week"
        onClick={() => show(addDaysTo(week[0], -7))}
      >
        <ChevronLeftIcon aria-hidden="true" />
      </Button>
      <Button
        variant="outline"
        size="icon"
        aria-label="Next week"
        disabled={thisWeek}
        focusableWhenDisabled
        onClick={() => show(addDaysTo(week[0], 7))}
      >
        <ChevronRightIcon aria-hidden="true" />
      </Button>
      <Button variant="outline" onClick={() => show(today)}>
        This week
      </Button>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {rangeTitle(week[0], week[6])}
      </p>
    </div>
  )

  return (
    <>
      {alert}
      {weekNav}
      {view}
      {tab === "week" && (
        <ArchivedHabits
          restoring={
            archive.isPending && archive.variables.archived === false
              ? archive.variables.id
              : null
          }
          onRestore={(habit) => {
            void restore(habit).then((restored) => {
              if (restored) announce(`Restored "${habit.name}"`)
            })
          }}
          onDelete={(habit) => {
            announce("")
            setDeleting(habit)
          }}
        />
      )}
      <UndoToast
        key={undoable?.id}
        action={undoable}
        onDismiss={() => setUndoable(null)}
      />
      <DeleteHabitDialog
        habit={deleting}
        heading={heading}
        onClose={() => setDeleting(null)}
        onDeleted={(name) => {
          // Its Undo would have nothing to undo.
          setUndoable(null)
          announce(`Deleted "${name}"`)
        }}
      />
    </>
  )
}

/**
 * /habits: Today, the habits due today to mark, Week, each habit with
 * its streaks and a week of days to mark, and History, its last 20 weeks
 * (#263). Days are
 * those of the timezone in the user's settings, as the server counts them.
 */
export function HabitsPage() {
  const settings = useSettings()
  const heading = useRef<HTMLHeadingElement>(null)
  const [params, setParams] = useSearchParams()
  const asked = params.get("tab") as Tab | null
  const tab: Tab = asked && TABS.includes(asked) ? asked : "today"
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Habit | null>(null)
  const [announcement, setAnnouncement] = useState("")
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <div className="flex touch-targets max-w-2xl flex-wrap items-center justify-between gap-3">
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight outline-none"
        >
          Habits
        </h1>
        <ToggleGroup
          aria-label="View"
          variant="outline"
          size="sm"
          value={[tab]}
          onValueChange={(values: string[]) => {
            // A click on the pressed item would leave nothing selected.
            const next = values[0] as Tab | undefined
            if (next) setParams(next === "today" ? {} : { tab: next })
          }}
        >
          <ToggleGroupItem value="today">
            <ListChecksIcon data-icon="inline-start" aria-hidden="true" />
            Today
          </ToggleGroupItem>
          <ToggleGroupItem value="week">
            <CalendarDaysIcon data-icon="inline-start" aria-hidden="true" />
            Week
          </ToggleGroupItem>
          <ToggleGroupItem value="history">
            <HistoryIcon data-icon="inline-start" aria-hidden="true" />
            History
          </ToggleGroupItem>
        </ToggleGroup>
        <Button
          className="ml-auto"
          onClick={() => {
            setAnnouncement("")
            setCreating(true)
          }}
        >
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          New habit
        </Button>
      </div>
      <QueryState
        query={settings}
        errorTitle="Could not load habits"
        loading={<HabitsSkeleton />}
      >
        {({ timezone }) => (
          <Habits
            tz={timezone}
            tab={tab}
            heading={heading}
            announce={setAnnouncement}
            onEdit={(habit) => {
              setAnnouncement("")
              setEditing(habit)
            }}
          />
        )}
      </QueryState>
      {creating && (
        <HabitDialog
          onClose={() => setCreating(false)}
          onSaved={(name) => {
            setCreating(false)
            setAnnouncement(`Created "${name}"`)
          }}
        />
      )}
      {editing && (
        <HabitDialog
          habit={editing}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null)
            setAnnouncement(`Saved "${name}"`)
          }}
        />
      )}
      {/* In the page from the start: a live region added with its text
          would not be read. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </main>
  )
}
