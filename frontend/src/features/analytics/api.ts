import { keepPreviousData, useQuery } from "@tanstack/react-query"

import type { PeriodKind } from "@/features/analytics/period"
import { api, type components } from "@/lib/api"

export type AnalyticsPeriod = components["schemas"]["AnalyticsPeriod"]

/** Every analytics period query starts with this key. */
export const analyticsKey = ["analytics", "period"] as const

/**
 * The figures for a week, month or year; with no date, the one that holds
 * the user's today (the server knows their timezone). While another period
 * loads, the last one stays on screen (isPlaceholderData), so changing the
 * period does not flash a skeleton.
 */
export function useAnalyticsPeriod({
  period,
  date,
}: {
  period: PeriodKind
  date: string | null
}) {
  return useQuery({
    queryKey: [...analyticsKey, period, date],
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/analytics/period", {
        params: { query: date ? { period, date } : { period } },
        signal,
      })
      return data!
    },
    placeholderData: keepPreviousData,
  })
}
