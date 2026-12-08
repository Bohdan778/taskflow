import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import { api, ApiError, type components } from "@/lib/api"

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

export type HabitCreate = components["schemas"]["HabitCreate"]

/** Creates a habit (POST /habits). It shows at once; the list then reloads. */
export function useCreateHabit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: HabitCreate) => {
      const { data } = await api.POST("/api/v1/habits", { body })
      return data!
    },
    onSuccess: async (created) => {
      await queryClient.cancelQueries({ queryKey: habitListKey })
      // The list is oldest first, so the new habit goes last.
      queryClient.setQueryData<Habit[]>(habitListKey, (list) =>
        list ? [...list, { ...created, logs: [] }] : list
      )
      void queryClient.invalidateQueries({ queryKey: habitListKey })
    },
  })
}

/**
 * Deletes a habit with its marks (DELETE /habits/{id}). One already gone
 * counts as deleted.
 */
export function useDeleteHabit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: number) => {
      try {
        await api.DELETE("/api/v1/habits/{habit_id}", {
          params: { path: { habit_id: id } },
        })
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
    },
    onSuccess: async (_, id) => {
      await queryClient.cancelQueries({ queryKey: habitListKey })
      queryClient.setQueryData<Habit[]>(habitListKey, (list) =>
        list?.filter((habit) => habit.id !== id)
      )
      queryClient.removeQueries({ queryKey: habitStatsKey(id) })
      void queryClient.invalidateQueries({ queryKey: habitListKey })
    },
  })
}

/** A day of a habit, and whether it is to be marked or not. */
export type Mark = { habitId: number; day: string; done: boolean }

const markKey = [...habitsKey, "mark"] as const

/**
 * The server's refusals that mean the day is already as asked. Both 404s
 * share the code "not_found", so the unmarked day is told from a deleted
 * habit by its message: `_HTTP` in app/modules/habits/router.py, pinned by
 * tests/test_habits.py.
 */
function alreadySo(error: unknown, done: boolean): boolean {
  if (!(error instanceof ApiError)) return false
  return done
    ? error.status === 409
    : error.status === 404 && error.message === "Mark not found"
}

async function sendMark({ habitId, day, done }: Mark) {
  const params = { path: { habit_id: habitId }, query: { log_date: day } }
  try {
    if (done) await api.POST("/api/v1/habits/{habit_id}/logs", { params })
    else await api.DELETE("/api/v1/habits/{habit_id}/logs", { params })
  } catch (error) {
    if (!alreadySo(error, done)) throw error
  }
}

/** The habit with the day marked or not; a log's id is never shown. */
function withMark(habit: Habit, { day, done }: Mark): Habit {
  const logs = habit.logs.filter((log) => log.log_date !== day)
  return {
    ...habit,
    logs: done ? [...logs, { id: 0, log_date: day }] : logs,
  }
}

/**
 * Marks a day or cancels its mark. The day shows as saved once the server
 * answers; the habits and the streaks then reload without waiting. After a
 * failure they reload too: the habit may be gone.
 */
export function useSetMark() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: markKey,
    mutationFn: sendMark,
    onSuccess: async (_, mark) => {
      // A load that set out before the write would undo it on screen.
      await queryClient.cancelQueries({ queryKey: habitListKey })
      queryClient.setQueryData<Habit[]>(habitListKey, (list) =>
        list?.map((habit) =>
          habit.id === mark.habitId ? withMark(habit, mark) : habit
        )
      )
      void queryClient.invalidateQueries({ queryKey: habitListKey })
      void queryClient.invalidateQueries({
        queryKey: habitStatsKey(mark.habitId),
      })
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: habitsKey })
    },
  })
}

/** The marks being saved now. */
export function usePendingMarks(): Mark[] {
  return useMutationState({
    filters: { mutationKey: markKey, status: "pending" },
    select: (mutation) => mutation.state.variables as Mark,
  })
}
