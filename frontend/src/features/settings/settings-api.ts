import { hashKey, useMutation, useQueryClient } from "@tanstack/react-query"

import { settingsKey, type UserSettings } from "@/features/calendar/api"
import { api, type components } from "@/lib/api"

export type SettingsUpdate = components["schemas"]["UserSettingsUpdate"]

/** Fields only the Telegram reminders read: nothing else shown changes. */
const REMINDER_FIELDS = new Set<string>([
  "remind_task_due",
  "task_due_lead_minutes",
  "remind_event_start",
  "event_start_lead_minutes",
  "morning_plan",
  "evening_summary",
])

/**
 * PATCH /users/me/settings. The answer is the new settings. Every other
 * query is asked again: the timezone decides the user's "today", which
 * habit streaks, analytics, the dashboard and the calendar all count from.
 * Not after a change of reminders only, which none of them show.
 */
export function useUpdateSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (update: SettingsUpdate) => {
      const { data } = await api.PATCH("/api/v1/users/me/settings", {
        body: update,
      })
      return data!
    },
    onSuccess: (settings, update) => {
      queryClient.setQueryData<UserSettings>(settingsKey, settings)
      if (Object.keys(update).every((key) => REMINDER_FIELDS.has(key))) return
      // Not the settings: the answer above is them, as the server has them.
      const settingsHash = hashKey(settingsKey)
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryHash !== settingsHash,
      })
    },
  })
}
