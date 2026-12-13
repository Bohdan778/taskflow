import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import { api, ApiError, type components } from "@/lib/api"

/** A habit with its marks and its streaks, which the server counts. */
export type Habit = components["schemas"]["HabitWithLogs"]

export const habitsKey = ["habits"] as const
export const habitListKey = [...habitsKey, "list"] as const

/**
 * The user's habits with all their marks and their streaks up to the user's
 * today, oldest habit first: one request for every habit (#178).
 */
export function useHabits() {
  return useQuery({
    queryKey: habitListKey,
    queryFn: async ({ signal }): Promise<Habit[]> => {
      const { data } = await api.GET("/api/v1/habits", { signal })
      return data!
    },
  })
}

export type HabitCreate = components["schemas"]["HabitCreate"]

/**
 * How many marks a week the habit needs, as the server counts it: every
 * day, each day of the mask (bit 0 Monday) or N.
 */
export function weekTarget(
  habit: Pick<Habit, "frequency_type" | "frequency_value">
): number {
  const value = habit.frequency_value ?? 0
  switch (habit.frequency_type) {
    case "weekly_count":
      return value
    case "weekdays":
      return [0, 1, 2, 3, 4, 5, 6].filter((bit) => (value >> bit) & 1).length
    default:
      return 7
  }
}

/**
 * Whether the habit is due on the day (YYYY-MM-DD), as the server counts
 * it: a habit on set days only on those (bit 0 Monday), any other every day.
 */
export function isScheduled(
  habit: Pick<Habit, "frequency_type" | "frequency_value">,
  day: string
): boolean {
  if (habit.frequency_type !== "weekdays") return true
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
  return Boolean(((habit.frequency_value ?? 0) >> weekday) & 1)
}

/** The browser's date, YYYY-MM-DD: a stand-in until the list reloads. */
function localDate(): string {
  return new Date().toLocaleDateString("en-CA")
}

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
      // The list is in the user's order and a new habit goes last. Its day
      // is the list's, unmarked, until the reload brings the server's.
      queryClient.setQueryData<Habit[]>(habitListKey, (list) => {
        const day = list?.[0]?.day.date ?? localDate()
        return list
          ? [
              ...list,
              {
                ...created,
                logs: [],
                current_streak: 0,
                longest_streak: 0,
                streak_unit:
                  created.frequency_type === "weekly_count" ? "week" : "day",
                day: {
                  date: day,
                  scheduled: isScheduled(created, day),
                  done: false,
                  week_done: 0,
                  week_target: weekTarget(created),
                },
              },
            ]
          : list
      })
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
      void queryClient.invalidateQueries({ queryKey: habitListKey })
    },
  })
}

/** A day of a habit, and whether it is to be marked or not. */
export type Mark = { habitId: number; day: string; done: boolean }

const markKey = [...habitsKey, "mark"] as const

/**
 * The server's refusals that mean the day is already as asked. A day with
 * no mark is told from a deleted habit, also a 404, by its code (`_HTTP` in
 * app/modules/habits/router.py).
 */
function alreadySo(error: unknown, done: boolean): boolean {
  if (!(error instanceof ApiError)) return false
  return done ? error.status === 409 : error.code === "mark_not_found"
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
 * answers; the habits, with their streaks, then reload without waiting.
 * After a failure they reload too: the habit may be gone.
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
