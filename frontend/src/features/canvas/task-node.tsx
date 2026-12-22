/**
 * A task card on the canvas (spec 5.4, mockup 04-task-card-states.svg).
 *
 * Not the board's TaskCard (#217, the point left open in #342's review):
 * on the board the column says the status, the title is a link and a drag
 * handle moves the card. Here the card itself is dragged by React Flow, a
 * click selects it and a double click or Enter opens the details, so a
 * title link would open the task on every click; and the card shows what
 * only the canvas needs, the status with its Done toggle and the Archived
 * state. The parts are shared with the board: PriorityBadge, ProjectLabel,
 * isOverdue and shortDate.
 */
import {
  NodeResizeControl,
  ResizeControlVariant,
  type Node,
  type NodeProps,
} from "@xyflow/react"
import { cn } from "cn"
import {
  ArchiveIcon,
  CalendarClockIcon,
  CalendarIcon,
  CircleCheckIcon,
  CircleIcon,
  ContrastIcon,
  GripVerticalIcon,
  Maximize2Icon,
} from "lucide-react"
import { memo } from "react"

import { ConnectorHandles } from "@/features/canvas/connector-edge"
import { dayStart, today } from "@/features/calendar/dates"
import { CARD_MAX_WIDTH, CARD_MIN_WIDTH } from "@/features/canvas/sync"
import { useSetTaskStatus, type Project } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import {
  isOverdue,
  PriorityBadge,
  ProjectLabel,
  shortDate,
  taskLinkAttribute,
} from "@/features/tasks/task-card"

export type TaskNodeData = {
  task: Task
  project?: Project
  /** The user's timezone, for the deadline. */
  tz: string
  /** Opens the task's details over the canvas. */
  onOpen(taskId: number): void
  /** Says that the Done toggle failed. */
  onStatusError(task: Task, error: unknown): void
  /**
   * The card lies in a project section while its task is in another
   * project (#219, spec 6.5): it says so and offers to move the task back
   * (not to an archived project) or to take the card out of the section.
   */
  elsewhere?: {
    project: Project
    onMoveBack?(): void
    /** Absent in the view without editing (#227). */
    onTakeOut?(): void
  }
}

export type TaskNode = Node<TaskNodeData, "task">

const STATUS = {
  todo: { label: "To do", Icon: CircleIcon, tone: "text-muted-foreground" },
  in_progress: {
    label: "In progress",
    Icon: ContrastIcon,
    tone: "text-amber-700 dark:text-amber-400",
  },
  done: {
    label: "Done",
    Icon: CircleCheckIcon,
    tone: "text-emerald-700 dark:text-emerald-400",
  },
  archived: {
    label: "Archived",
    Icon: ArchiveIcon,
    tone: "text-muted-foreground",
  },
} as const

/**
 * The circle before the title: marks the task done, or open again (To do)
 * if it is done. The same change as in Tasks, through the same API.
 */
function DoneToggle({
  task,
  onError,
}: {
  task: Task
  onError(error: unknown): void
}) {
  const setStatus = useSetTaskStatus(task.id)
  const { Icon, tone } = STATUS[task.status]
  const done = task.status === "done"
  if (task.status === "archived") {
    return (
      <span className={cn("mt-0.5 flex size-5 shrink-0", tone)}>
        <ArchiveIcon aria-hidden="true" className="size-4" />
      </span>
    )
  }
  return (
    <button
      type="button"
      aria-pressed={done}
      aria-label={`Done: ${task.title}`}
      disabled={setStatus.isPending}
      onClick={() => setStatus.mutate(done ? "todo" : "done", { onError })}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        // 28 px to press (24 px at least, WCAG 2.5.8) in the 20 px it
        // takes beside the title.
        "canvas-card-control nodrag -m-1 flex size-7 shrink-0 items-center justify-center rounded-full outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60",
        tone
      )}
    >
      <Icon aria-hidden="true" className="size-4" />
    </button>
  )
}

/**
 * What a card shows besides its title, in words: status, priority, date,
 * project (#371).
 */
export function cardSummary(
  task: Task,
  project: Project | undefined,
  tz: string,
  overdue: boolean,
  elsewhere: boolean
): string {
  return [
    STATUS[task.status].label,
    `Priority P${task.priority}`,
    task.due_at &&
      `${shortDate(task.due_at, tz)}${overdue ? " · Overdue" : ""}`,
    project ? project.name : "No project",
    elsewhere && "In another project",
  ]
    .filter(Boolean)
    .join(", ")
}

export const TaskCardNode = memo(function TaskCardNode({
  data,
  selected,
}: NodeProps<TaskNode>) {
  const { task, project, tz } = data
  const titleId = `canvas-task-${task.id}-title`
  const overdue = isOverdue(task, dayStart(today(tz), tz))
  const done = task.status === "done"
  const archived = task.status === "archived"
  const status = STATUS[task.status]
  return (
    <>
      <article
        aria-labelledby={titleId}
        data-status={task.status}
        className={cn(
          "relative flex min-h-18 w-full overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow",
          selected && "ring-2 ring-ring",
          done && "opacity-75",
          archived && "bg-muted text-muted-foreground"
        )}
      >
        <span
          aria-hidden="true"
          className="w-1.5 shrink-0 bg-muted-foreground/30"
          // The project's own colour, chosen by the user.
          style={
            project?.color ? { backgroundColor: project.color } : undefined
          }
        />
        {/* Far out the parts below are hidden (#371): this line says them
            to screen readers then; canvas-editor.css shows it only there. */}
        <span className="canvas-card-summary sr-only">
          {cardSummary(task, project, tz, overdue, !!data.elsewhere)}
        </span>
        <div className="canvas-card-body flex min-w-0 flex-1 flex-col gap-2 p-3">
          <div className="flex items-start gap-2">
            <DoneToggle
              task={task}
              onError={(error) => data.onStatusError(task, error)}
            />
            <h3
              id={titleId}
              className={cn(
                "canvas-card-title line-clamp-3 min-w-0 flex-1 text-sm leading-snug font-semibold wrap-break-word",
                done && "font-medium text-muted-foreground line-through"
              )}
            >
              {task.title}
            </h3>
            <button
              type="button"
              aria-label={`Open details: ${task.title}`}
              title="Open details"
              onClick={() => data.onOpen(task.id)}
              onDoubleClick={(event) => event.stopPropagation()}
              className="canvas-card-control nodrag -m-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              {...{ [taskLinkAttribute]: task.id }}
            >
              <Maximize2Icon aria-hidden="true" className="size-3.5" />
            </button>
          </div>
          <div className="canvas-card-meta flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className={cn("font-medium whitespace-nowrap", status.tone)}>
              {status.label}
            </span>
            <PriorityBadge priority={task.priority} />
            {task.due_at && (
              <span
                className={cn(
                  "flex items-center gap-1 whitespace-nowrap",
                  overdue && "font-semibold text-destructive"
                )}
              >
                {overdue ? (
                  <CalendarClockIcon aria-hidden="true" className="size-3.5" />
                ) : (
                  <CalendarIcon aria-hidden="true" className="size-3.5" />
                )}
                {shortDate(task.due_at, tz)}
                {overdue && " · Overdue"}
              </span>
            )}
            {project ? (
              <ProjectLabel project={project} />
            ) : (
              <span>No project</span>
            )}
          </div>
          {data.elsewhere && (
            <div className="canvas-card-meta flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
              <span className="font-medium text-amber-700 dark:text-amber-400">
                In another project
              </span>
              {data.elsewhere.onMoveBack && (
                <button
                  type="button"
                  aria-label={`Move task back to ${data.elsewhere.project.name}: ${task.title}`}
                  onClick={data.elsewhere.onMoveBack}
                  onDoubleClick={(event) => event.stopPropagation()}
                  className="nodrag rounded-md px-1.5 py-0.5 font-medium underline-offset-2 outline-none hover:bg-muted hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  Move task back
                </button>
              )}
              {data.elsewhere.onTakeOut && (
                <button
                  type="button"
                  aria-label={`Take card out of section: ${task.title}`}
                  onClick={data.elsewhere.onTakeOut}
                  onDoubleClick={(event) => event.stopPropagation()}
                  className="nodrag rounded-md px-1.5 py-0.5 font-medium underline-offset-2 outline-none hover:bg-muted hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  Take card out of section
                </button>
              )}
            </div>
          )}
        </div>
      </article>
      <ConnectorHandles />
      {selected && (
        // Outside the card's box: its overflow-hidden would clip the
        // control's edge, and a press there would drag the card instead.
        <NodeResizeControl
          variant={ResizeControlVariant.Line}
          position="right"
          resizeDirection="horizontal"
          minWidth={CARD_MIN_WIDTH}
          maxWidth={CARD_MAX_WIDTH}
          className="nodrag canvas-width-control"
        >
          <span
            aria-hidden="true"
            className="absolute top-1/2 left-1/2 flex h-8 w-3 -translate-1/2 items-center justify-center rounded-sm border bg-card text-muted-foreground shadow-xs"
          >
            <GripVerticalIcon className="size-3" />
          </span>
        </NodeResizeControl>
      )}
    </>
  )
})
