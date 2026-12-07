import { useState } from "react"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { AnalyticsPeriod } from "@/features/analytics/api"
import { bucketLabel, type Granularity } from "@/features/analytics/period"
import { type ChartView, ViewToggle } from "@/features/analytics/view-toggle"
import { useReducedMotion } from "@/hooks/use-reduced-motion"

/** Long enough to see the lines come in, short enough not to wait for them. */
const LINE_ANIMATION_MS = 400

// Completed is the headline series, so it takes the first slot.
const config = {
  completed: { label: "Completed", color: "var(--chart-1)" },
  created: { label: "Created", color: "var(--chart-2)" },
} satisfies ChartConfig

/** Tasks created and completed per day (week, over a year) of the period. */
export function TrendCard({
  trend,
  granularity,
}: {
  trend: AnalyticsPeriod["trend"]
  granularity: Granularity
}) {
  const [view, setView] = useState<ChartView>("chart")
  // Recharts redraws the lines on every period change and resize: briefly,
  // and not at all for a user who asked for less motion.
  const animation = {
    isAnimationActive: !useReducedMotion(),
    animationDuration: LINE_ANIMATION_MS,
  }
  const label = (start: string) => bucketLabel(start, granularity)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Completion trend</CardTitle>
        <CardDescription>
          Tasks created and completed per {granularity}
        </CardDescription>
        <CardAction>
          <ViewToggle
            label="Completion trend view"
            view={view}
            onViewChange={setView}
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        {view === "chart" ? (
          <ChartContainer config={config} className="aspect-auto h-72 w-full">
            <LineChart
              accessibilityLayer
              data={trend}
              margin={{ top: 8, left: 0, right: 8 }}
            >
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="start"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={24}
                tickFormatter={(start: string) =>
                  // "Week of 1 Dec" is too long for a tick; the tooltip and
                  // the table say it in full.
                  label(start).replace(/^Week of /, "")
                }
              />
              <YAxis
                allowDecimals={false}
                tickLine={false}
                axisLine={false}
                width={32}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(start) => label(String(start))}
                  />
                }
              />
              <ChartLegend content={<ChartLegendContent />} />
              <Line
                dataKey="completed"
                type="monotone"
                stroke="var(--color-completed)"
                strokeWidth={2}
                dot={false}
                {...animation}
              />
              <Line
                dataKey="created"
                type="monotone"
                stroke="var(--color-created)"
                strokeWidth={2}
                dot={false}
                {...animation}
              />
            </LineChart>
          </ChartContainer>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead className="text-right">Created</TableHead>
                <TableHead className="text-right">Completed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {trend.map((bucket) => (
                <TableRow key={bucket.start}>
                  <TableCell>{label(bucket.start)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {bucket.created}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {bucket.completed}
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
