import { useState } from "react"

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { AnalyticsPeriod } from "@/features/analytics/api"
import { type ChartView, ViewToggle } from "@/features/analytics/view-toggle"

type ProjectFigures = AnalyticsPeriod["projects"][number]

/** A project's name, or what tasks without one go under. */
export function projectName(name: string | null): string {
  return name ?? "No project"
}

/** Share of the bar: completed of created, full when nothing was created. */
function share({ created, completed }: ProjectFigures): number {
  return created > 0 ? Math.min(completed / created, 1) : 1
}

/**
 * Per project, tasks completed against tasks created in the period, as a
 * meter. Completed also counts tasks created before the period, so it can
 * exceed created: then the row gives both counts instead of "4 of 2".
 */
export function ProjectsCard({
  projects,
}: {
  projects: AnalyticsPeriod["projects"]
}) {
  const [view, setView] = useState<ChartView>("chart")

  return (
    <Card>
      <CardHeader>
        <CardTitle>Projects</CardTitle>
        <CardDescription>Tasks completed of those created</CardDescription>
        {projects.length > 0 && (
          <CardAction>
            <ViewToggle
              label="Projects view"
              view={view}
              onViewChange={setView}
            />
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {projects.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No tasks created or completed
          </p>
        ) : view === "chart" ? (
          <ul className="flex flex-col gap-4">
            {projects.map((project) => (
              <li
                key={project.project_id ?? "none"}
                className="flex flex-col gap-1.5"
              >
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium">
                    {projectName(project.name)}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    <ProjectFigure project={project} />
                  </span>
                </div>
                {/* The row's text carries the value. */}
                <div
                  aria-hidden="true"
                  className="h-2 overflow-hidden rounded-full bg-chart-1/15"
                >
                  <div
                    className="h-full rounded-full bg-chart-1"
                    style={{ width: `${share(project) * 100}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead className="text-right">Created</TableHead>
                <TableHead className="text-right">Completed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.map((project) => (
                <TableRow key={project.project_id ?? "none"}>
                  <TableCell className="max-w-48 truncate">
                    {projectName(project.name)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {project.created}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {project.completed}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

function ProjectFigure({ project }: { project: ProjectFigures }) {
  const { created, completed } = project
  if (created === 0) return <>{completed} completed</>
  if (completed > created) {
    return (
      <>
        {completed} completed · {created} created
      </>
    )
  }
  return (
    <>
      {completed} of {created}
      <span className="sr-only"> completed</span>
    </>
  )
}
