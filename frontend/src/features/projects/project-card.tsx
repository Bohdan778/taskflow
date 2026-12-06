import type { ReactNode } from "react"
import { Link } from "react-router"

import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { colorName } from "@/features/projects/colors"
import type { Project } from "@/features/tasks/api"
import { COLUMNS, type BoardStatus } from "@/features/tasks/board"

export type TaskCounts = Record<BoardStatus, number>

/** The project's color as a dot; its name is read out, not only seen. */
export function ProjectColor({
  color,
  className = "size-3",
}: {
  color: string | null
  className?: string
}) {
  return (
    <span className="flex flex-none items-center">
      <span
        aria-hidden="true"
        className={`${className} rounded-full border border-border`}
        style={color === null ? undefined : { backgroundColor: color }}
      />
      <span className="sr-only">Color: {colorName(color)}</span>
    </span>
  )
}

/** "2 to do · 0 in progress · 1 done" */
export function countsLabel(counts: TaskCounts) {
  return COLUMNS.map(
    ({ status, title }) => `${counts[status]} ${title.toLowerCase()}`
  ).join(" · ")
}

type ProjectCardProps = {
  project: Project
  /** Undefined while the tasks load, or when they could not be loaded. */
  counts: TaskCounts | undefined
  /** The project's menu, in the card's corner. */
  actions?: ReactNode
}

/** A project in the list: its name links to its page. */
export function ProjectCard({ project, counts, actions }: ProjectCardProps) {
  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle className="flex min-w-0 items-center gap-2">
          <ProjectColor color={project.color} />
          <Link
            to={`/projects/${project.id}`}
            className="truncate underline-offset-4 hover:underline"
          >
            {project.name}
          </Link>
        </CardTitle>
        {actions && <CardAction>{actions}</CardAction>}
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {project.description && (
          <p className="line-clamp-2 text-muted-foreground">
            {project.description}
          </p>
        )}
        {counts && (
          <p className="text-muted-foreground">{countsLabel(counts)}</p>
        )}
      </CardContent>
    </Card>
  )
}
