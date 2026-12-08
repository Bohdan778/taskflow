import { useQuery } from "@tanstack/react-query"

import { tasksKey } from "@/features/tasks/api"
import { api, type components } from "@/lib/api"

export type Dashboard = components["schemas"]["Dashboard"]
export type DashboardEvent = components["schemas"]["ScheduleEventRead"]

/**
 * Under the tasks key: every task write (quick add, a board move, a save in
 * the task details) already reloads the tasks queries, and so the dashboard.
 * Event writes do not, but the calendar is another page: the dashboard
 * reloads when it is opened again.
 */
export const dashboardKey = [...tasksKey, "dashboard"] as const

/** The start page's figures for the user's today (GET /dashboard). */
export function useDashboard() {
  return useQuery({
    queryKey: dashboardKey,
    queryFn: async ({ signal }): Promise<Dashboard> => {
      const { data } = await api.GET("/api/v1/dashboard", { signal })
      return data!
    },
  })
}
