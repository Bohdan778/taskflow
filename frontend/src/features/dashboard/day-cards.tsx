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

export function eventTime(event: DashboardEvent, tz: string): string {
  const start = timeOf(new Date(event.start_time), tz)
  const end = timeOf(new Date(event.end_time), tz)
  return `${start}–${end}`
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
                dayLabel(dayOf(tz, new Date(task.due_at!)), DAY_PATTERN)
              )
            )}
          </ul>
          <MoreLink
            hidden={data.overdue.total - data.overdue.tasks.length}
            to="/tasks"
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
              meta={eventTime(event, data.timezone)}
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
  at: Date
  day: string
  to: string
  meta: string
  title: string
}

/** Deadlines and events of the next days, by time, grouped by local day. */
function upcomingDays(data: Dashboard): [string, UpcomingItem[]][] {
  const tz = data.timezone
  const items: UpcomingItem[] = [
    ...data.upcoming.tasks.map((task) => {
      const at = new Date(task.due_at!)
      return {
        key: `task-${task.id}`,
        at,
        day: dayOf(tz, at),
        to: `/tasks/${task.id}`,
        meta: `Due ${timeOf(at, tz)}`,
        title: task.title,
      }
    }),
    ...data.upcoming_events.events.map((event) => {
      const at = new Date(event.start_time)
      const day = dayOf(tz, at)
      return {
        key: `event-${event.id}`,
        at,
        day,
        to: calendarDay(day),
        meta: eventTime(event, tz),
        title: event.title,
      }
    }),
  ].sort((a, b) => a.at.getTime() - b.at.getTime())
  const days = new Map<string, UpcomingItem[]>()
  for (const item of items) {
    days.set(item.day, [...(days.get(item.day) ?? []), item])
  }
  return [...days]
}

export function UpcomingCard({
  data,
  className,
}: {
  data: Dashboard
  className?: string
}) {
  const days = upcomingDays(data)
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
        hidden={data.upcoming.total - data.upcoming.tasks.length}
        to="/tasks"
        what="deadlines"
      />
      <MoreLink
        hidden={data.upcoming_events.total - data.upcoming_events.events.length}
        to="/calendar"
        what="events"
      />
    </DashboardCard>
  )
}
