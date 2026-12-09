import { ChartNoAxesColumnIcon } from "lucide-react"
import { useSearchParams } from "react-router"

import { QueryState, shownData } from "@/components/query-state"
import { EmptyState, LoadingState } from "@/components/states"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardDescription,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { AnalyticsToolbar } from "@/features/analytics/analytics-toolbar"
import {
  type AnalyticsPeriod,
  useAnalyticsPeriod,
} from "@/features/analytics/api"
import {
  formatRate,
  isApiDay,
  type PeriodKind,
  parsePeriodParams,
  periodBounds,
  periodTitle,
  shiftDay,
} from "@/features/analytics/period"
import { HabitsCard } from "@/features/analytics/habits-card"
import { ProjectsCard } from "@/features/analytics/projects-card"
import { TimeCard } from "@/features/analytics/time-card"
import { TrendCard } from "@/features/analytics/trend-card"
import { describeError } from "@/lib/api/errors"
import { cn } from "@/lib/utils"

/**
 * Task figures for a week, month or year. The period lives in the URL
 * (?period=week&date=2026-12-07), so Back steps back through the periods
 * viewed and a link opens the same one; with no date the server picks the
 * period that holds the user's today. Changing the kind keeps the day.
 */
export function AnalyticsPage() {
  const [params, setParams] = useSearchParams()
  const { period, date } = parsePeriodParams(params)
  const query = useAnalyticsPeriod({ period, date })
  // Not the last period's figures while a failed one is retried (#152).
  const data = shownData(query)

  const show = (kind: PeriodKind, day: string | null) =>
    setParams(day ? { period: kind, date: day } : { period: kind })
  // A step goes to the day just before or after the period shown. While the
  // next one loads, the one shown is the last period, and a step from it
  // would repeat the step just taken: wait for it. Past the days the API
  // takes there is nothing to step to.
  // When the period failed to load there is no answer to read its days from:
  // with a day in the URL its bounds are plain day arithmetic, so the page
  // still names it and steps on; without one only the server knows today.
  // A retry clears the error while it runs (QueryState keeps showing it), but
  // errorUpdatedAt, which belongs to this period's query, stays.
  const failed =
    data === undefined && (query.isError || query.errorUpdatedAt > 0)
  const bounds =
    data && !query.isPlaceholderData
      ? data
      : failed && date
        ? periodBounds(period, date)
        : undefined
  const stepTo = (day: string | undefined) =>
    day && isApiDay(day) ? () => show(period, day) : undefined

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <AnalyticsToolbar
        period={period}
        title={
          data
            ? periodTitle(data.period, data.start, data.end)
            : bounds && periodTitle(period, bounds.start, bounds.end)
        }
        timezone={data?.timezone}
        failed={failed}
        onPeriodChange={(kind) => show(kind, date)}
        onPrevious={stepTo(bounds && shiftDay(bounds.start, -1))}
        onNext={stepTo(bounds && shiftDay(bounds.end, 1))}
        onCurrent={() => show(period, null)}
      />
      {query.isError && data !== undefined && (
        // The figures on screen stay; only refreshing them failed.
        <Alert variant="destructive">
          <AlertTitle>Could not refresh analytics</AlertTitle>
          <AlertDescription>{describeError(query.error)}</AlertDescription>
          <AlertAction>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
              focusableWhenDisabled
            >
              {query.isFetching && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )}
      <QueryState
        query={query}
        errorTitle="Could not load analytics"
        loading={
          <LoadingState label="Loading analytics">
            <TilesSkeleton />
          </LoadingState>
        }
      >
        {(figures) => (
          // While the next period loads, the last one stays, dimmed.
          <section
            aria-label="Figures"
            aria-busy={query.isPlaceholderData}
            className={cn(
              "flex flex-col gap-4 transition-opacity",
              query.isPlaceholderData && "opacity-60"
            )}
          >
            {isQuiet(figures) ? (
              <EmptyState
                icon={ChartNoAxesColumnIcon}
                title="No activity in this period"
                description="Tasks created or completed, scheduled time and habit marks will show up here."
              />
            ) : (
              <>
                <TaskTiles tasks={figures.tasks} />
                <TrendCard
                  trend={figures.trend}
                  granularity={figures.granularity}
                />
                <div className="grid gap-4 lg:grid-cols-2">
                  <ProjectsCard projects={figures.projects} />
                  <TimeCard allocation={figures.time_allocation} />
                  <HabitsCard habits={figures.habits} />
                </div>
              </>
            )}
          </section>
        )}
      </QueryState>
    </main>
  )
}

/**
 * Nothing was created, completed, overdue, scheduled or marked in the
 * period. A habit's streak alone is not activity: it may predate the period.
 */
function isQuiet(figures: AnalyticsPeriod): boolean {
  const { created, completed, overdue } = figures.tasks
  return (
    created === 0 &&
    completed === 0 &&
    overdue === 0 &&
    figures.trend.every((b) => b.created === 0 && b.completed === 0) &&
    figures.projects.length === 0 &&
    figures.time_allocation.length === 0 &&
    figures.habits.every((habit) => habit.marks === 0)
  )
}

function TaskTiles({ tasks }: { tasks: AnalyticsPeriod["tasks"] }) {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <StatTile label="Created" value={String(tasks.created)} />
      <StatTile label="Completed" value={String(tasks.completed)} />
      <StatTile
        label="Completion rate"
        value={formatRate(tasks.completion_rate)}
        note={
          tasks.completion_rate === null
            ? "No tasks created"
            : "Of tasks created, done in the period"
        }
      />
      <StatTile
        label="Overdue"
        value={String(tasks.overdue)}
        note="Not done by their deadline"
      />
    </div>
  )
}

function StatTile({
  label,
  value,
  note,
}: {
  label: string
  value: string
  note?: string
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {note && (
        <CardContent className="text-xs text-muted-foreground">
          {note}
        </CardContent>
      )}
    </Card>
  )
}

function TilesSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-28 rounded-xl" />
      ))}
    </div>
  )
}
