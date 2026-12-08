import { Progress } from "@/components/ui/progress"
import type { Dashboard, DashboardEvent } from "@/features/dashboard/api"
import {
  CardLink,
  DashboardCard,
  ItemRow,
  MoreLink,
  Nothing,
} from "@/features/dashboard/dashboard-card"
import { dayLabel, today as dayOf, timeOf } from "@/features/calendar/dates"
import type { Task } from "@/features/tasks/board"

/*
 * The blocks about the user's day: progress, tasks due today, today's events
 * and the next days. Times are shown in the dashboard's timezone (the user's
 * settings), the one the server cut the days in.
 */

const DAY_PATTERN = "EEE d MMM"

/** The day as pattern says, with the year if it is not the year of `from`. */
function dateLabel(day: string, from: string, pattern: string): string {
  const sameYear = day.slice(0, 4) === from.slice(0, 4)
  return dayLabel(day, sameYear ? pattern : `${pattern} yyyy`)
}

/**
 * An event's times as listed under `day`: "09:00–10:00", with the date of a
 * start or an end that falls on another day. An end at 00:00 closes the day
 * before. The no-break spaces leave a narrow column to wrap after the dash
 * or between a date and its time.
 */
function eventTime(event: DashboardEvent, tz: string, day: string): string {
  const start = new Date(event.start_time)
  const end = new Date(event.end_time)
  const from = timeOf(start, tz)
  const to = timeOf(end, tz)
  const startDay = dayOf(tz, start)
  const lastDay = dayOf(tz, new Date(end.getTime() - 1))
  if (startDay === day && lastDay === day) return `${from}–${to}`
  const dated = (on: string, time: string) =>
    `${dateLabel(on, day, "d MMM").replaceAll(" ", "\u00a0")} ${time}`
  const first = startDay === day ? from : dated(startDay, from)
  const last = lastDay === day ? to : dated(dayOf(tz, end), to)
  return `${first}\u00a0– ${last}`
}

function calendarDay(day: string) {
  return `/calendar?view=day&date=${day}`
}

export function ProgressCard({ data }: { data: Dashboard }) {
  const { planned, completed } = data.progress
  return (
    <DashboardCard
      title="Daily progress"
      description="Tasks due today and tasks finished today."
    >
      {planned === 0 ? (
        <Nothing>Nothing planned for today</Nothing>
      ) : (
        <Progress
          value={completed}
          max={planned}
          aria-label="Tasks done today"
          getAriaValueText={() => `${completed} of ${planned} done`}
        >
          <p className="text-2xl font-semibold tabular-nums">
            {`${completed} of ${planned} done`}
          </p>
        </Progress>
      )}
    </DashboardCard>
  )
}

export function TodayCard({
  data,
  className,
}: {
  data: Dashboard
  className?: string
}) {
  const tz = data.timezone
  const row = (task: Task, meta: string) => (
    <ItemRow
      key={task.id}
      to={`/tasks/${task.id}`}
      meta={meta}
      title={task.title}
    />
  )
  return (
    <DashboardCard
      title="Today"
      action={<CardLink to="/tasks">Open tasks</CardLink>}
      className={className}
    >
      {data.today.tasks.length === 0 ? (
        <Nothing>Nothing due today</Nothing>
      ) : (
        <ul className="flex flex-col">
          {data.today.tasks.map((task) =>
            row(task, `Due ${timeOf(new Date(task.due_at!), tz)}`)
          )}
        </ul>
      )}
      <MoreLink
        hidden={data.today.total - data.today.tasks.length}
        to="/tasks"
        what="due today"
      />
      {data.overdue.total > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="px-2 text-sm font-medium text-destructive">Overdue</h3>
          <ul className="flex flex-col">
            {data.overdue.tasks.map((task) =>
              row(
                task,
                dateLabel(
                  dayOf(tz, new Date(task.due_at!)),
                  data.date,
                  DAY_PATTERN
                )
              )
            )}
          </ul>
          <MoreLink
            hidden={data.overdue.total - data.overdue.tasks.length}
            to="/tasks?due=overdue"
            what="overdue"
          />
        </div>
      )}
    </DashboardCard>
  )
}

export function ScheduleCard({ data }: { data: Dashboard }) {
  return (
    <DashboardCard
      title="Today's schedule"
      action={<CardLink to={calendarDay(data.date)}>Open calendar</CardLink>}
    >
      {data.events_today.length === 0 ? (
        <Nothing>No events today</Nothing>
      ) : (
        <ul className="flex flex-col">
          {data.events_today.map((event) => (
            <ItemRow
              key={event.id}
              to={calendarDay(data.date)}
              meta={eventTime(event, data.timezone, data.date)}
              title={event.title}
            />
          ))}
        </ul>
      )}
    </DashboardCard>
  )
}

type UpcomingItem = {
  key: string
  kind: "task" | "event"
  at: Date
  day: string
  to: string
  meta: string
  title: string
}

/**
 * Up to when a list the server cut at its limit is complete: the time of its
 * last item shown (the server sorts by it). A list sent whole is complete
 * throughout.
 */
function shownUntil<T>(shown: T[], total: number, at: (item: T) => string) {
  if (shown.length >= total) return Infinity
  return shown.length ? new Date(at(shown.at(-1)!)).getTime() : -Infinity
}

/**
 * Deadlines and events of the next days, by time, grouped by local day, and
 * how many of each are not shown. The server cuts the two lists apart, so
 * past the end of a cut list the other one would show days as if they had
 * none of its kind: items are shown only up to where both lists are complete.
 */
function upcomingDays(data: Dashboard) {
  const tz = data.timezone
  const { upcoming, upcoming_events: events } = data
  const until = Math.min(
    shownUntil(upcoming.tasks, upcoming.total, (task) => task.due_at!),
    shownUntil(events.events, events.total, (event) => event.start_time)
  )
  const items: UpcomingItem[] = [
    ...upcoming.tasks.map((task) => {
      const at = new Date(task.due_at!)
      return {
        key: `task-${task.id}`,
        kind: "task" as const,
        at,
        day: dayOf(tz, at),
        to: `/tasks/${task.id}`,
        meta: `Due ${timeOf(at, tz)}`,
        title: task.title,
      }
    }),
    ...events.events.map((event) => {
      const at = new Date(event.start_time)
      const day = dayOf(tz, at)
      return {
        key: `event-${event.id}`,
        kind: "event" as const,
        at,
        day,
        to: calendarDay(day),
        meta: eventTime(event, tz, day),
        title: event.title,
      }
    }),
  ]
    .filter((item) => item.at.getTime() <= until)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
  const days = new Map<string, UpcomingItem[]>()
  for (const item of items) {
    days.set(item.day, [...(days.get(item.day) ?? []), item])
  }
  const shown = (kind: UpcomingItem["kind"]) =>
    items.filter((item) => item.kind === kind).length
  return {
    days: [...days],
    hiddenTasks: upcoming.total - shown("task"),
    hiddenEvents: events.total - shown("event"),
  }
}

export function UpcomingCard({
  data,
  className,
}: {
  data: Dashboard
  className?: string
}) {
  const { days, hiddenTasks, hiddenEvents } = upcomingDays(data)
  return (
    <DashboardCard
      title="Upcoming"
      description="Deadlines and events of the next 7 days."
      className={className}
    >
      {days.length === 0 ? (
        <Nothing>Nothing in the next 7 days</Nothing>
      ) : (
        days.map(([day, items]) => (
          <div key={day} className="flex flex-col gap-1">
            <h3 className="px-2 text-sm font-medium">
              {dayLabel(day, DAY_PATTERN)}
            </h3>
            <ul className="flex flex-col">
              {items.map((item) => (
                <ItemRow
                  key={item.key}
                  to={item.to}
                  meta={item.meta}
                  title={item.title}
                />
              ))}
            </ul>
          </div>
        ))
      )}
      <MoreLink
        hidden={hiddenTasks}
        to="/tasks"
        what={hiddenTasks === 1 ? "deadline" : "deadlines"}
      />
      <MoreLink
        hidden={hiddenEvents}
        to="/calendar"
        what={hiddenEvents === 1 ? "event" : "events"}
      />
    </DashboardCard>
  )
}
