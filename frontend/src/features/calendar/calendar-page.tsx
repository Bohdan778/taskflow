import { useState } from "react"
import { useSearchParams } from "react-router"

import { QueryState } from "@/components/query-state"
import { LoadingState } from "@/components/states"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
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
import { useIsMobile } from "@/hooks/use-mobile"
import { describeError } from "@/lib/api/errors"

function GridSkeleton() {
  return (
    <>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="min-h-80 w-full flex-1" />
    </>
  )
}

/**
 * /calendar: the user's events by day, week or month, in the timezone from
 * their settings. The view and the day shown live in the URL
 * (?view=week&date=2026-12-07), so a period can be linked to and Back works.
 * With no view in the URL a phone opens three days and a wider screen a week:
 * seven columns on a phone are too narrow to read (#123).
 * Settings that fail to refresh in the background keep the calendar (and an
 * open event form) on screen: QueryState shows the error only when none loaded.
 */
export function CalendarPage() {
  const settings = useSettings()

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <QueryState
        query={settings}
        errorTitle="Could not load your settings"
        errorLevel={1}
        loading={
          <>
            <h1 className="sr-only">Calendar</h1>
            <LoadingState label="Loading calendar">
              <GridSkeleton />
            </LoadingState>
          </>
        }
      >
        {(data) => (
          <Calendar
            tz={data.timezone}
            workStart={data.work_day_start.slice(0, 5)}
          />
        )}
      </QueryState>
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
  const mobile = useIsMobile()
  // Chosen once: turning a phone sideways must not swap the view under the
  // user (Google Calendar keeps it too).
  const [defaultView] = useState<CalendarView>(mobile ? "3day" : "week")
  const view = parseView(params.get("view"), defaultView)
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
      {events.isError && events.data !== undefined && (
        // The events on screen stay; only refreshing them failed.
        <Alert variant="destructive">
          <AlertTitle>Could not refresh events</AlertTitle>
          <AlertDescription>{describeError(events.error)}</AlertDescription>
          <AlertAction>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void events.refetch()}
              disabled={events.isFetching}
              focusableWhenDisabled
            >
              {events.isFetching && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )}
      <QueryState
        query={events}
        errorTitle="Could not load events"
        loading={
          <LoadingState label="Loading events">
            <GridSkeleton />
          </LoadingState>
        }
      >
        {(list) =>
          view === "month" ? (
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
          )
        }
      </QueryState>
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
