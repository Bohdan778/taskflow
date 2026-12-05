import { keepPreviousData, useQuery } from "@tanstack/react-query"

import type { Interval } from "@/features/calendar/dates"
import { api, type components } from "@/lib/api"

export type ScheduleEvent = components["schemas"]["ScheduleEventRead"]
export type UserSettings = components["schemas"]["UserSettingsRead"]
/** An event with its times as instants. */
export type CalendarEvent = ScheduleEvent & Interval

/** Every query of events starts with this key: invalidate it after a write. */
export const scheduleKey = ["schedule"] as const
export const settingsKey = ["users", "me", "settings"] as const

export function toCalendarEvent(event: ScheduleEvent): CalendarEvent {
  return {
    ...event,
    start: new Date(event.start_time),
    end: new Date(event.end_time),
  }
}

/** The user's settings: the calendar reads its timezone from them. */
export function useSettings() {
  return useQuery({
    queryKey: settingsKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/users/me/settings", { signal })
      return data!
    },
  })
}

/** The user's events that intersect the range, by start time. */
export function useEvents(range: Interval) {
  const start = range.start.toISOString()
  const end = range.end.toISOString()
  return useQuery({
    queryKey: [...scheduleKey, start, end],
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/schedule", {
        params: { query: { start, end } },
        signal,
      })
      return data!.map(toCalendarEvent)
    },
    // Keep the previous period on screen while the next one loads.
    placeholderData: keepPreviousData,
  })
}
