import { TZDate } from "@date-fns/tz"
import { cn } from "cn"
import { format } from "date-fns/format"
import { CalendarIcon } from "lucide-react"
import type { ComponentProps, ReactNode } from "react"
import { Link, useLocation } from "react-router"

import { Badge } from "@/components/ui/badge"
import type { Project } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"

/** Marks the link to a task on the page, for focus after its details close. */
export const taskLinkAttribute = "data-task-link"

export const browserTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone

/**
 * A link that opens the task's details over the board, keeping the board's
 * view and filters (the search) for when the details close.
 */
export function TaskLink({
  task,
  className,
}: {
  task: Task
  className?: string
}) {
  const { search } = useLocation()
  return (
    <Link
      to={{ pathname: `/tasks/${task.id}`, search }}
      state={{ fromTasks: true }}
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

export function priorityVariant(
  priority: number
): ComponentProps<typeof Badge>["variant"] {
  if (priority <= 2) return "default"
  return priority === 3 ? "secondary" : "outline"
}

export function PriorityBadge({ priority }: { priority: number }) {
  return (
    <Badge variant={priorityVariant(priority)}>
      <span className="sr-only">Priority </span>P{priority}
    </Badge>
  )
}

export function ProjectLabel({ project }: { project: Project }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full bg-muted-foreground"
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
  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "flex flex-col gap-2 rounded-lg border bg-card p-3 text-card-foreground shadow-xs",
        className
      )}
      {...props}
    >
      <div className="flex items-start gap-1">
        {handle}
        <h3
          id={titleId}
          className="min-w-0 flex-1 py-0.5 text-sm leading-snug font-medium wrap-break-word"
        >
          <TaskLink
            task={task}
            className="rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </h3>
        {actions}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        <PriorityBadge priority={task.priority} />
        {project && <ProjectLabel project={project} />}
        {task.due_at && (
          <span className="flex items-center gap-1">
            <CalendarIcon aria-hidden="true" className="size-3.5" />
            Due {shortDate(task.due_at, tz ?? browserTimezone())}
          </span>
        )}
      </div>
    </article>
  )
}
