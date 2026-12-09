import { hashKey, useMutation, useQueryClient } from "@tanstack/react-query"

import { settingsKey, type UserSettings } from "@/features/calendar/api"
import { api, type components } from "@/lib/api"

export type SettingsUpdate = components["schemas"]["UserSettingsUpdate"]

/**
 * PATCH /users/me/settings. The answer is the new settings. Every other
 * query is asked again: the timezone decides the user's "today", which
 * habit streaks, analytics, the dashboard and the calendar all count from.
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
    onSuccess: (settings) => {
      queryClient.setQueryData<UserSettings>(settingsKey, settings)
      // Not the settings: the answer above is them, as the server has them.
      const settingsHash = hashKey(settingsKey)
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryHash !== settingsHash,
      })
    },
  })
}
