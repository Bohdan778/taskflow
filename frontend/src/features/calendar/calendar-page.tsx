import { useState } from "react"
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
  fromLocalInput,
  parseDay,
  parseView,
  rangeOf,
  shiftDay,
  titleOf,
  toLocalInput,
  today,
  visibleDays,
  type CalendarView,
} from "@/features/calendar/dates"
import {
  EventDialog,
  type EventDialogMode,
} from "@/features/calendar/event-dialog"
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
          workStart={settings.data.work_day_start.slice(0, 5)}
        />
      )}
    </main>
  )
}

/** The next full hour on the clock in tz, e.g. 14:00 at 13:20. */
function nextFullHour(tz: string, now = new Date()): Date {
  const hour = fromLocalInput(`${toLocalInput(now, tz).slice(0, 13)}:00`, tz)!
  return new Date(hour.getTime() + 3600_000)
}

function Calendar({ tz, workStart }: { tz: string; workStart: string }) {
  const [params, setParams] = useSearchParams()
  const view = parseView(params.get("view"))
  const day = parseDay(params.get("date"), tz)
  const days = visibleDays(view, day)
  const events = useEvents(rangeOf(days, tz))
  const [dialog, setDialog] = useState<EventDialogMode | null>(null)
  const [conflictIds, setConflictIds] = useState<ReadonlySet<number>>(
    () => new Set()
  )

  function show(nextView: CalendarView, nextDay: string) {
    setParams({ view: nextView, date: nextDay })
  }

  const onCreate = (start: Date) => setDialog({ kind: "create", start })
  const onEdit = (event: CalendarEvent) => setDialog({ kind: "edit", event })
  function closeDialog() {
    setDialog(null)
    setConflictIds(new Set())
  }

  const list = events.data ?? []
  const firstHour = Math.max(Number(workStart.slice(0, 2)) - 1, 0)

  return (
    <>
      <CalendarToolbar
        view={view}
        title={titleOf(view, day)}
        timezone={tz}
        onViewChange={(next) => show(next, day)}
        onStep={(step) => show(view, shiftDay(view, day, step))}
        onToday={() => show(view, today(tz))}
        onNewEvent={() => onCreate(nextFullHour(tz))}
      />
      <p id="event-conflict-note" className="sr-only">
        Overlaps the time of the event being edited.
      </p>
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
          conflictIds={conflictIds}
          // A new event on a day starts when the working day does.
          onCreateOn={(cell) =>
            onCreate(fromLocalInput(`${cell}T${workStart}`, tz)!)
          }
          onEdit={onEdit}
          onShowDay={(cell) => show("day", cell)}
        />
      ) : (
        <TimeGrid
          days={days}
          tz={tz}
          events={list}
          conflictIds={conflictIds}
          firstHour={firstHour}
          onCreate={onCreate}
          onEdit={onEdit}
        />
      )}
      {dialog && (
        <EventDialog
          mode={dialog}
          tz={tz}
          onClose={closeDialog}
          onConflictsChange={setConflictIds}
        />
      )}
    </>
  )
}
