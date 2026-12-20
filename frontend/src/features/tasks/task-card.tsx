import { TZDate } from "@date-fns/tz"
import { cn } from "cn"
import { format } from "date-fns/format"
import { CalendarClockIcon, CalendarIcon, FlagIcon } from "lucide-react"
import type { ComponentProps, ReactNode } from "react"
import { Link, useLocation } from "react-router"

import { dayStart, today } from "@/features/calendar/dates"
import type { Project } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import {
  openedFromPageState,
  TASKS_PAGE,
  taskDetailsPath,
} from "@/features/tasks/task-details-route"
import { browserTimezone } from "@/lib/timezone"

/**
 * Marks what opens a task's details on a page (TaskLink, or any focusable
 * element a page gives it): focus returns there when the details close.
 */
export const taskLinkAttribute = "data-task-link"

/**
 * A link that opens the task's details over the page it is on (the Tasks
 * board unless `page` says otherwise), keeping the page's view and filters
 * (the search) for when the details close.
 */
export function TaskLink({
  task,
  page = TASKS_PAGE,
  className,
}: {
  task: Task
  /** The page under the details, as TaskDetailsSheet's `page`. */
  page?: string
  className?: string
}) {
  const { search } = useLocation()
  return (
    <Link
      to={{ pathname: taskDetailsPath(page, task.id), search }}
      state={openedFromPageState}
      className={className}
      {...{ [taskLinkAttribute]: task.id }}
    >
      {task.title}
    </Link>
  )
}

/** "10 Dec" in tz; with the year when it is not this year there. */
export function shortDate(at: string, tz: string, now = new Date()): string {
  const day = new TZDate(at, tz)
  const sameYear = day.getFullYear() === new TZDate(now, tz).getFullYear()
  return format(day, sameYear ? "d MMM" : "d MMM yyyy")
}

/**
 * The priority's colour: red for P1, orange for P2, grey for the rest, all
 * AA on a card. The P number and the filled flag say it without colour.
 */
export function priorityTone(priority: number): string {
  if (priority === 1) return "text-destructive"
  if (priority === 2) return "text-orange-700 dark:text-orange-400"
  return "text-muted-foreground"
}

export function PriorityBadge({ priority }: { priority: number }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap tabular-nums",
        priorityTone(priority)
      )}
    >
      <FlagIcon
        aria-hidden="true"
        className="size-3.5"
        fill={priority <= 2 ? "currentColor" : "none"}
      />
      <span className="sr-only">Priority </span>P{priority}
    </span>
  )
}

export function ProjectLabel({ project }: { project: Project }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-[3px] bg-muted-foreground"
        // The project's own colour, chosen by the user.
        style={project.color ? { backgroundColor: project.color } : undefined}
      />
      <span className="truncate">{project.name}</span>
    </span>
  )
}

type TaskCardProps = {
  task: Task
  project?: Project
  /** The user's timezone, for the deadline; the browser's until it loads. */
  tz?: string
  /** The drag handle, before the title. */
  handle?: ReactNode
  /** The card's menu, after the title. */
  actions?: ReactNode
  /** For a copy of the card (the one under the pointer while dragging). */
  titleId?: string
  className?: string
} & Omit<ComponentProps<"article">, "children">

/**
 * Whether an open task is overdue: due before the start of the user's today
 * (todayStart), as the Overdue filter and the dashboard count it. A task due
 * earlier today is not overdue yet; a done one never is.
 */
export function isOverdue(task: Task, todayStart: Date): boolean {
  const open = task.status === "todo" || task.status === "in_progress"
  return open && task.due_at !== null && new Date(task.due_at) < todayStart
}

/** A task on the board: title (a link to its details), priority, project, deadline. */
export function TaskCard({
  task,
  project,
  tz,
  handle,
  actions,
  titleId = `task-${task.id}-title`,
  className,
  ...props
}: TaskCardProps) {
  const zone = tz ?? browserTimezone()
  const overdue = isOverdue(task, dayStart(today(zone), zone))
  const done = task.status === "done"
  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border bg-card p-3.5 text-card-foreground shadow-xs transition-shadow hover:shadow-sm",
        className
      )}
      {...props}
    >
      <div className="flex items-start gap-1">
        {handle}
        <h3
          id={titleId}
          className={cn(
            "min-w-0 flex-1 py-0.5 text-sm leading-snug font-semibold wrap-break-word",
            done && "font-medium text-muted-foreground line-through"
          )}
        >
          <TaskLink
            task={task}
            className="rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </h3>
        {actions}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        {project && <ProjectLabel project={project} />}
        <PriorityBadge priority={task.priority} />
        {task.due_at && (
          <span
            className={cn(
              "ml-auto flex items-center gap-1 whitespace-nowrap",
              overdue && "font-semibold text-destructive"
            )}
          >
            {overdue ? (
              <CalendarClockIcon aria-hidden="true" className="size-3.5" />
            ) : (
              <CalendarIcon aria-hidden="true" className="size-3.5" />
            )}
            {overdue && <span className="sr-only">Overdue,</span>}
            <span>{`Due ${shortDate(task.due_at, zone)}`}</span>
          </span>
        )}
      </div>
    </article>
  )
}
