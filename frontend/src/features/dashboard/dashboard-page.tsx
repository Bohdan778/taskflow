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
import { MfaReminder } from "@/features/dashboard/mfa-reminder"
import { QuickAddCard } from "@/features/dashboard/quick-add-card"

const GRID = "grid gap-4 lg:grid-cols-3"
const COLUMN = "flex min-w-0 flex-col gap-4"

/**
 * The start page (spec 4.2): the user's day at a glance, from one request
 * (GET /dashboard) cut in the timezone from their settings. Each block links
 * to its own page; tasks open their details over the board.
 */
export function DashboardPage() {
  const query = useDashboard()
  return (
    <main className="flex touch-targets flex-1 flex-col gap-5 p-4 md:p-7">
      <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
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
            <p className="-mt-3 text-sm text-muted-foreground">
              {`${dayLabel(data.date, "EEEE, d MMMM")} · ${data.timezone}`}
            </p>
            <MfaReminder />
            <ProgressCard data={data} />
            {/* Two columns on wide screens: the day's lists on the left,
                the schedule and the tools beside them. */}
            <div className={GRID}>
              <div className={`${COLUMN} lg:col-span-2`}>
                <TodayCard data={data} />
                <UpcomingCard data={data} />
              </div>
              <div className={COLUMN}>
                <ScheduleCard data={data} />
                <QuickAddCard data={data} />
                <BoardCard data={data} />
                <AssistantCard />
              </div>
            </div>
          </>
        )}
      </QueryState>
    </main>
  )
}
