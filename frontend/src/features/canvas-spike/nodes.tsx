/**
 * SPIKE #213: the canvas's nodes are ordinary React components on our
 * tokens (bg-card, border, text-muted-foreground), so both themes come from
 * index.css with no React Flow theme of their own.
 */
import type { NodeProps } from "@xyflow/react"
import { cn } from "cn"
import {
  CalendarIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
} from "lucide-react"
import { memo } from "react"

import { PriorityBadge } from "@/features/tasks/task-card"

import type { SectionNode, TaskNode } from "./model"

const STATUS = {
  todo: { label: "To do", Icon: CircleIcon },
  in_progress: { label: "In progress", Icon: CircleDashedIcon },
  done: { label: "Done", Icon: CircleCheckIcon },
} as const

export const TaskCardNode = memo(function TaskCardNode({
  data,
  selected,
}: NodeProps<TaskNode>) {
  const { label, Icon } = STATUS[data.status]
  return (
    <article
      aria-label={data.title}
      className={cn(
        "flex h-24 w-60 overflow-hidden rounded-lg border bg-card text-card-foreground shadow-xs",
        selected && "ring-2 ring-ring",
        data.status === "done" && "opacity-70"
      )}
    >
      <span
        aria-hidden="true"
        className="w-1.5 shrink-0 bg-muted"
        style={
          data.projectColor ? { backgroundColor: data.projectColor } : undefined
        }
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-2.5">
        <h3
          className={cn(
            "line-clamp-2 text-sm leading-snug font-medium",
            data.status === "done" && "line-through"
          )}
        >
          {data.title}
        </h3>
        <div className="mt-auto flex items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Icon aria-hidden="true" className="size-3.5" />
            {label}
          </span>
          <PriorityBadge priority={data.priority} />
          {data.due && (
            <span className="inline-flex items-center gap-1">
              <CalendarIcon aria-hidden="true" className="size-3.5" />
              {data.due}
            </span>
          )}
          {data.projectName && (
            <span className="truncate">{data.projectName}</span>
          )}
        </div>
      </div>
    </article>
  )
})

export const SectionBoxNode = memo(function SectionBoxNode({
  data,
}: NodeProps<SectionNode>) {
  return (
    <section
      aria-label={`Section ${data.title}`}
      data-drop-target={data.dropTarget ? "" : undefined}
      className={cn(
        "size-full rounded-xl border-2 border-dashed border-border bg-muted/40 transition-colors",
        data.dropTarget && "border-primary bg-primary/10"
      )}
    >
      <header className="flex items-center gap-2 px-3 py-2 text-sm font-semibold">
        {data.title}
        {data.projectName && (
          <span className="rounded bg-secondary px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
            Project section
          </span>
        )}
        {data.dropTarget && data.projectName && (
          <span className="ml-auto text-xs font-medium text-primary">
            Move to {data.projectName}
          </span>
        )}
      </header>
    </section>
  )
})
