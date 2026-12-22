import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"

import type { Interval } from "@/features/calendar/dates"
import { api, type components } from "@/lib/api"
import { readAllPages } from "@/lib/api/pages"

export type ScheduleEvent = components["schemas"]["ScheduleEventRead"]
export type UserSettings = components["schemas"]["UserSettingsRead"]
export type EventCreate = components["schemas"]["ScheduleEventCreate"]
export type EventUpdate = components["schemas"]["ScheduleEventUpdate"]
/** An event with its times as instants. */
export type CalendarEvent = ScheduleEvent & Interval

/** Every query of events starts with this key: invalidate it after a write. */
export const scheduleKey = ["schedule"] as const
export const settingsKey = ["users", "me", "settings"] as const
export const tasksKey = ["tasks", "calendar-options"] as const

/** The most tasks GET /tasks returns in one page; enough to pick from. */
const TASK_OPTIONS_LIMIT = 500
const CONFLICT_CHECK_DELAY_MS = 300
/** The most events GET /schedule returns at once (EVENTS_PAGE_MAX, #329). */
const EVENTS_PAGE = 500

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

function eventsQuery(start: string, end: string) {
  return {
    queryKey: [...scheduleKey, start, end],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const events = await readAllPages(EVENTS_PAGE, (limit, offset) =>
        api.GET("/api/v1/schedule", {
          params: { query: { start, end, limit, offset } },
          signal,
        })
      )
      return events.map(toCalendarEvent)
    },
  }
}

/**
 * The user's events that intersect the range, by start time. A period not
 * loaded yet is pending (the page shows its loading state): the previous
 * period's events would not fall on the new days, and an empty grid would
 * read as a free week. A period seen before comes from the cache at once.
 */
export function useEvents(range: Interval) {
  return useQuery(
    eventsQuery(range.start.toISOString(), range.end.toISOString())
  )
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

/**
 * The user's events that overlap a time being edited, asked from the server
 * (it knows events outside the range on screen), a moment after the time
 * stops changing. The edited event itself is left out. Empty while the time
 * is not valid.
 */
export function useConflicts(
  range: Interval | null,
  excludeId: number | null
): CalendarEvent[] {
  const key = range
    ? `${range.start.toISOString()}|${range.end.toISOString()}`
    : null
  const debounced = useDebounced(key, CONFLICT_CHECK_DELAY_MS)
  const [start, end] = debounced?.split("|") ?? ["", ""]
  const query = useQuery({
    ...eventsQuery(start, end),
    enabled: debounced !== null && debounced === key,
  })
  if (debounced === null || debounced !== key || !query.data) return []
  return query.data.filter((event) => event.id !== excludeId)
}

/** The user's tasks to link an event to (the first page, by board order). */
export function useTaskOptions() {
  return useQuery({
    queryKey: tasksKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/tasks", {
        params: { query: { limit: TASK_OPTIONS_LIMIT } },
        signal,
      })
      return data!
    },
  })
}

type SaveEvent =
  | { kind: "create"; body: EventCreate }
  | { kind: "update"; id: number; body: EventUpdate }

export function useSaveEvent() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (save: SaveEvent) => {
      if (save.kind === "create") {
        await api.POST("/api/v1/schedule", { body: save.body })
      } else {
        await api.PATCH("/api/v1/schedule/{event_id}", {
          params: { path: { event_id: save.id } },
          body: save.body,
        })
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: scheduleKey }),
  })
}

export function useDeleteEvent() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: number) => {
      await api.DELETE("/api/v1/schedule/{event_id}", {
        params: { path: { event_id: id } },
      })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: scheduleKey }),
  })
}
