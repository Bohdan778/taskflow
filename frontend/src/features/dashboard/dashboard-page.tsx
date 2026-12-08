import { QueryState } from "@/components/query-state"
import { LoadingState } from "@/components/states"
import { Skeleton } from "@/components/ui/skeleton"
import { dayLabel } from "@/features/calendar/dates"
import { useDashboard } from "@/features/dashboard/api"
import { AssistantCard } from "@/features/dashboard/assistant-card"
import { BoardCard } from "@/features/dashboard/board-card"
import {
  ProgressCard,
  ScheduleCard,
  TodayCard,
  UpcomingCard,
} from "@/features/dashboard/day-cards"
import { QuickAddCard } from "@/features/dashboard/quick-add-card"

const GRID = "grid gap-4 lg:grid-cols-3"

/**
 * The start page (spec 4.2): the user's day at a glance, from one request
 * (GET /dashboard) cut in the timezone from their settings. Each block links
 * to its own page; tasks open their details over the board.
 */
export function DashboardPage() {
  const query = useDashboard()
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
      <QueryState
        query={query}
        errorTitle="Could not load the dashboard"
        loading={
          <LoadingState label="Loading the dashboard…">
            <div className={GRID}>
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-40 rounded-xl" />
              ))}
            </div>
          </LoadingState>
        }
      >
        {(data) => (
          <>
            <p className="-mt-2 text-muted-foreground">
              {`${dayLabel(data.date, "EEEE, d MMMM")} · ${data.timezone}`}
            </p>
            <div className={GRID}>
              <ProgressCard data={data} />
              <QuickAddCard data={data} />
              <AssistantCard />
              <TodayCard data={data} className="lg:col-span-2" />
              <ScheduleCard data={data} />
              <UpcomingCard data={data} className="lg:col-span-2" />
              <BoardCard data={data} />
            </div>
          </>
        )}
      </QueryState>
    </main>
  )
}
