import { useQuery } from "@tanstack/react-query"

import { api, type components } from "@/lib/api"

export type Habit = components["schemas"]["HabitWithLogs"]
export type HabitStats = components["schemas"]["HabitStats"]

export const habitsKey = ["habits"] as const
export const habitListKey = [...habitsKey, "list"] as const
export const habitStatsKey = (id: number) =>
  [...habitsKey, "stats", id] as const

/** The user's habits with all their marks, oldest habit first. */
export function useHabits() {
  return useQuery({
    queryKey: habitListKey,
    queryFn: async ({ signal }): Promise<Habit[]> => {
      const { data } = await api.GET("/api/v1/habits", { signal })
      return data!
    },
  })
}

/** A habit's streaks. The server counts them, up to the user's today. */
export function useHabitStats(id: number) {
  return useQuery({
    queryKey: habitStatsKey(id),
    queryFn: async ({ signal }): Promise<HabitStats> => {
      const { data } = await api.GET("/api/v1/habits/{habit_id}/stats", {
        params: { path: { habit_id: id } },
        signal,
      })
      return data!
    },
  })
}
