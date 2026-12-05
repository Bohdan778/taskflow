import { useSearchParams } from "react-router"

import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  useEvents,
  useSettings,
  type CalendarEvent,
} from "@/features/calendar/api"
import { CalendarToolbar } from "@/features/calendar/calendar-toolbar"
import {
  parseDay,
  parseView,
  rangeOf,
  shiftDay,
  titleOf,
  today,
  visibleDays,
  type CalendarView,
} from "@/features/calendar/dates"
import { MonthGrid } from "@/features/calendar/month-grid"
import { TimeGrid } from "@/features/calendar/time-grid"

function LoadError({ message, onRetry }: { message: string; onRetry(): void }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{message}</AlertTitle>
      <AlertAction>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </AlertAction>
    </Alert>
  )
}

function GridSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="flex flex-1 flex-col gap-2"
    >
      <Skeleton className="h-10 w-full" />
      <Skeleton className="min-h-80 w-full flex-1" />
    </div>
  )
}

/**
 * /calendar: the user's events by day, week or month, in the timezone from
 * their settings. The view and the day shown live in the URL
 * (?view=week&date=2026-12-07), so a period can be linked to and Back works.
 */
export function CalendarPage() {
  const settings = useSettings()

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      {settings.isPending ? (
        <>
          <h1 className="sr-only">Calendar</h1>
          <GridSkeleton label="Loading calendar" />
        </>
      ) : settings.isError ? (
        <>
          <h1 className="text-2xl font-semibold tracking-tight">Calendar</h1>
          <LoadError
            message="Could not load your settings."
            onRetry={() => void settings.refetch()}
          />
        </>
      ) : (
        <Calendar
          tz={settings.data.timezone}
          firstHour={Math.max(
            Number(settings.data.work_day_start.slice(0, 2)) - 1,
            0
          )}
        />
      )}
    </main>
  )
}

function Calendar({ tz, firstHour }: { tz: string; firstHour: number }) {
  const [params, setParams] = useSearchParams()
  const view = parseView(params.get("view"))
  const day = parseDay(params.get("date"), tz)
  const days = visibleDays(view, day)
  const events = useEvents(rangeOf(days, tz))

  function show(nextView: CalendarView, nextDay: string) {
    setParams({ view: nextView, date: nextDay })
  }

  // Event dialog: filled in by the next step (#25, task 4).
  function onCreate(start: Date) {
    void start
  }
  function onEdit(event: CalendarEvent) {
    void event
  }

  const list = events.data ?? []

  return (
    <>
      <CalendarToolbar
        view={view}
        title={titleOf(view, day)}
        timezone={tz}
        onViewChange={(next) => show(next, day)}
        onStep={(step) => show(view, shiftDay(view, day, step))}
        onToday={() => show(view, today(tz))}
        onNewEvent={() => onCreate(new Date())}
      />
      {events.isError && (
        <LoadError
          message="Could not load events."
          onRetry={() => void events.refetch()}
        />
      )}
      {events.isPending ? (
        <GridSkeleton label="Loading events" />
      ) : view === "month" ? (
        <MonthGrid
          days={days}
          day={day}
          tz={tz}
          events={list}
          onCreateOn={(cell) => onCreate(new Date(rangeOf([cell], tz).start))}
          onEdit={onEdit}
          onShowDay={(cell) => show("day", cell)}
        />
      ) : (
        <TimeGrid
          days={days}
          tz={tz}
          events={list}
          firstHour={firstHour}
          onCreate={onCreate}
          onEdit={onEdit}
        />
      )}
    </>
  )
}
