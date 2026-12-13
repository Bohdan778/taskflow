import {
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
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
  useHabits,
  usePendingMarks,
  useSetMark,
  type Habit,
} from "@/features/habits/api"
import { HabitCard } from "@/features/habits/habit-card"
import { TodayTab } from "@/features/habits/today-tab"
import { UndoToast, type Undoable } from "@/features/habits/undo-toast"
import { DeleteHabitDialog, HabitDialog } from "@/features/habits/habit-dialog"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"

type Failure = { title: string; message: string }

/** The tabs of /habits (#263): `?tab=week`, Today by default. */
type Tab = "today" | "week"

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
 * The habits with the seven days up to `?to=` (the user's today by default:
 * a later or broken value shows that too), and the way to other weeks.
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
  const end = asked < today ? asked : today
  const week = Array.from({ length: 7 }, (_, i) => addDaysTo(end, i - 6))

  function show(to: string) {
    // Today is left out of the URL, so a bookmark keeps up with the days.
    setParams(to < today ? { tab: "week", to } : { tab: "week" })
  }

  /**
   * Today's mark of the habit, set or cancelled at once, with an Undo
   * instead of a confirmation; Undo does the opposite the same way.
   */
  function toggleToday(habit: Habit, done: boolean) {
    const text = done ? `"${habit.name}" done` : `"${habit.name}" not done`
    // Said, and Undo offered, once the mark is saved: a failed one has its
    // alert, and an Undo sent while the mark is still on its way could
    // reach the server first and be undone by it.
    setUndoable(null)
    void toggle(habit, today, done).then((saved) => {
      if (!saved) return
      announce(text)
      undoCount.current += 1
      setUndoable({
        id: undoCount.current,
        text,
        undo: (refocus) => {
          void toggle(habit, today, !done).then((undone) => {
            if (undone) announce(`Undone: ${text}`)
          })
          // Back to the habit's mark, or the heading if the habit is gone:
          // focus on the removed toast would fall to <body>.
          if (refocus) {
            const mark = document.querySelector<HTMLElement>(
              `[data-habit="${habit.id}"] [aria-pressed]`
            )
            ;(mark ?? heading.current)?.focus()
          }
        },
      })
    })
  }

  /** Saves the day's mark; true once the server has it. */
  function toggle(habit: Habit, day: string, done: boolean) {
    setFailure(null)
    // mutateAsync: mutate's own callbacks run only for the latest of several
    // days saved at once.
    return setMark
      .mutateAsync({ habitId: habit.id, day, done })
      .then(() => true)
      .catch((error: unknown) => {
        const gone = error instanceof ApiError && error.status === 404
        // Deleted here while the day was saving: the user knows.
        const listed = queryClient
          .getQueryData<Habit[]>(habitListKey)
          ?.some((item) => item.id === habit.id)
        if (gone && !listed) return false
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
        return false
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
          description="Add something you want to do every day."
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
            onDelete={(habit) => {
              announce("")
              setDeleting(habit)
            }}
          />
        ) : (
          <div className="flex max-w-2xl flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label="Previous week"
                onClick={() => show(addDaysTo(end, -7))}
              >
                <ChevronLeftIcon aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label="Next week"
                disabled={end === today}
                focusableWhenDisabled
                onClick={() => show(addDaysTo(end, 7))}
              >
                <ChevronRightIcon aria-hidden="true" />
              </Button>
              <Button variant="outline" onClick={() => show(today)}>
                Today
              </Button>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {rangeTitle(week[0], end)}
              </p>
            </div>
            <ul aria-label="Habits" className="flex flex-col gap-4">
              {list.map((habit) => (
                <li key={habit.id} data-habit={habit.id}>
                  <HabitCard
                    habit={habit}
                    week={week}
                    today={today}
                    saving={savingDays(habit.id)}
                    onToggle={(day, done) => void toggle(habit, day, done)}
                    onDelete={() => {
                      announce("")
                      setDeleting(habit)
                    }}
                  />
                </li>
              ))}
            </ul>
          </div>
        )
      }
    </QueryState>
  )

  return (
    <>
      {alert}
      {view}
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
 * /habits: Today, the habits due today to mark, and Week, each habit with
 * its streaks and a week of days to mark (#263). Days are
 * those of the timezone in the user's settings, as the server counts them.
 */
export function HabitsPage() {
  const settings = useSettings()
  const heading = useRef<HTMLHeadingElement>(null)
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get("tab") === "week" ? "week" : "today"
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Habit | null>(null)
  const [announcement, setAnnouncement] = useState("")
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <div className="flex max-w-2xl flex-wrap items-center justify-between gap-3">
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
            if (next) setParams(next === "week" ? { tab: "week" } : {})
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
