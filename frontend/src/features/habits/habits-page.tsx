import {
  ChevronLeftIcon,
  ChevronRightIcon,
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
import { formErrorFrom } from "@/features/auth/validation"
import { useSettings } from "@/features/calendar/api"
import {
  addDaysTo,
  dayLabel,
  dayStart,
  parseDay,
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
import { DeleteHabitDialog, HabitDialog } from "@/features/habits/habit-dialog"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"

type Failure = { title: string; message: string }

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
  heading,
  announce,
}: {
  tz: string
  heading: RefObject<HTMLElement | null>
  announce(text: string): void
}) {
  const habits = useHabits()
  const queryClient = useQueryClient()
  const [deleting, setDeleting] = useState<Habit | null>(null)
  const setMark = useSetMark()
  const pending = usePendingMarks()
  const [failure, setFailure] = useState<Failure | null>(null)
  const [params, setParams] = useSearchParams()
  const today = useToday(tz)
  const asked = parseDay(params.get("to"), tz)
  const end = asked < today ? asked : today
  const week = Array.from({ length: 7 }, (_, i) => addDaysTo(end, i - 6))

  function show(to: string) {
    // Today is left out of the URL, so a bookmark keeps up with the days.
    setParams(to < today ? { to } : {})
  }

  function toggle(habit: Habit, day: string, done: boolean) {
    setFailure(null)
    // mutateAsync: mutate's own callbacks run only for the latest of several
    // days saved at once.
    setMark
      .mutateAsync({ habitId: habit.id, day, done })
      .catch((error: unknown) => {
        const gone = error instanceof ApiError && error.status === 404
        // Deleted here while the day was saving: the user knows.
        const listed = queryClient
          .getQueryData<Habit[]>(habitListKey)
          ?.some((item) => item.id === habit.id)
        if (gone && !listed) return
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
      {(list) => (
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
              {`${dayLabel(week[0], "d MMM")} – ${dayLabel(end, "d MMM yyyy")}`}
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
                  onToggle={(day, done) => toggle(habit, day, done)}
                  onDelete={() => {
                    announce("")
                    setDeleting(habit)
                  }}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </QueryState>
  )

  return (
    <>
      {alert}
      {view}
      <DeleteHabitDialog
        habit={deleting}
        heading={heading}
        onClose={() => setDeleting(null)}
        onDeleted={(name) => announce(`Deleted "${name}"`)}
      />
    </>
  )
}

/**
 * /habits: each habit with its streaks and a week of days to mark. Days are
 * those of the timezone in the user's settings, as the server counts them.
 */
export function HabitsPage() {
  const settings = useSettings()
  const heading = useRef<HTMLHeadingElement>(null)
  const [creating, setCreating] = useState(false)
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
        <Button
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
          <Habits tz={timezone} heading={heading} announce={setAnnouncement} />
        )}
      </QueryState>
      {creating && (
        <HabitDialog
          onClose={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false)
            setAnnouncement(`Created "${name}"`)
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
