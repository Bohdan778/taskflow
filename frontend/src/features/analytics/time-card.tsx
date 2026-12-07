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
import { formatMinutes } from "@/features/analytics/period"
import { projectName } from "@/features/analytics/projects-card"
import { type ChartView, ViewToggle } from "@/features/analytics/view-toggle"

/**
 * Scheduled event time per task project, largest first (the server's
 * order), each bar as long as its share of the largest.
 */
export function TimeCard({
  allocation,
}: {
  allocation: AnalyticsPeriod["time_allocation"]
}) {
  const [view, setView] = useState<ChartView>("chart")
  const largest = Math.max(...allocation.map((entry) => entry.minutes), 1)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Time allocation</CardTitle>
        <CardDescription>Scheduled event time by task project</CardDescription>
        {allocation.length > 0 && (
          <CardAction>
            <ViewToggle
              label="Time allocation view"
              view={view}
              onViewChange={setView}
            />
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {allocation.length === 0 ? (
          <p className="text-sm text-muted-foreground">No scheduled events</p>
        ) : view === "chart" ? (
          <ul className="flex flex-col gap-4">
            {allocation.map((entry) => (
              <li
                key={entry.project_id ?? "none"}
                className="flex flex-col gap-1.5 text-sm"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate font-medium">
                    {projectName(entry.name)}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {formatMinutes(entry.minutes)}
                  </span>
                </div>
                {/* Every bar on the same full-width track, so lengths compare;
                    the row's text carries the value. */}
                <div aria-hidden="true" className="h-2">
                  <div
                    data-slot="bar"
                    className="h-full min-w-1 rounded-full bg-chart-1"
                    style={{ width: `${(entry.minutes / largest) * 100}%` }}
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
                <TableHead className="text-right">Time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {allocation.map((entry) => (
                <TableRow key={entry.project_id ?? "none"}>
                  <TableCell className="max-w-48 truncate">
                    {projectName(entry.name)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMinutes(entry.minutes)}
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
