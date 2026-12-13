import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import { countOn, isScheduled, weekTarget } from "@/features/habits/schedule"
import { api, ApiError, type components } from "@/lib/api"

/** A habit with its marks and its streaks, which the server counts. */
export type Habit = components["schemas"]["HabitWithLogs"]

export const habitsKey = ["habits"] as const
export const habitListKey = [...habitsKey, "list"] as const
export const archivedListKey = [...habitsKey, "archived"] as const
export const historyKey = [...habitsKey, "history"] as const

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

/** The habits in the archive (GET /habits?archived=true), once asked for. */
export function useArchivedHabits(enabled: boolean) {
  return useQuery({
    queryKey: archivedListKey,
    enabled,
    queryFn: async ({ signal }): Promise<Habit[]> => {
      const { data } = await api.GET("/api/v1/habits", {
        params: { query: { archived: true } },
        signal,
      })
      return data!
    },
  })
}

/**
 * The habits' marks over 20 weeks up to today and how much of their last 30
 * days they kept (GET /habits/history): the History tab (#263), loaded once
 * it is open.
 */
export type HabitHistoryPage = components["schemas"]["HabitHistoryPage"]

export function useHabitHistory(enabled: boolean) {
  return useQuery({
    queryKey: historyKey,
    enabled,
    queryFn: async ({ signal }): Promise<HabitHistoryPage> => {
      const { data } = await api.GET("/api/v1/habits/history", { signal })
      return data!
    },
  })
}

export type HabitCreate = components["schemas"]["HabitCreate"]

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
                  count: 0,
                  done: false,
                  week_done: 0,
                  week_target: weekTarget(created),
                },
              },
            ]
          : list
      })
      void queryClient.invalidateQueries({ queryKey: habitListKey })
      void queryClient.invalidateQueries({ queryKey: historyKey })
    },
  })
}

export type HabitUpdate = components["schemas"]["HabitUpdate"]

/**
 * Changes a habit's fields (PATCH /habits/{id}): the list shows them at once
 * and then reloads, as a new frequency recounts its streaks.
 */
export function useUpdateHabit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: number; body: HabitUpdate }) => {
      const { data } = await api.PATCH("/api/v1/habits/{habit_id}", {
        params: { path: { habit_id: id } },
        body,
      })
      return data!
    },
    onSuccess: async (updated) => {
      await queryClient.cancelQueries({ queryKey: habitListKey })
      queryClient.setQueryData<Habit[]>(habitListKey, (list) =>
        list?.map((habit) =>
          habit.id === updated.id ? { ...habit, ...updated } : habit
        )
      )
      void queryClient.invalidateQueries({ queryKey: habitListKey })
      // A new target or frequency recounts the last 30 days.
      void queryClient.invalidateQueries({ queryKey: historyKey })
    },
  })
}

/**
 * Puts a habit in the archive or brings it back (PATCH /habits/{id} with
 * `archived`). An archived habit leaves the list at once; both lists then
 * reload, a restored habit coming back last.
 */
export function useArchiveHabit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, archived }: { id: number; archived: boolean }) => {
      const { data } = await api.PATCH("/api/v1/habits/{habit_id}", {
        params: { path: { habit_id: id } },
        body: { archived },
      })
      return data!
    },
    onSuccess: async (_, { id }) => {
      await queryClient.cancelQueries({ queryKey: habitsKey })
      const without = (list: Habit[] | undefined) =>
        list?.filter((habit) => habit.id !== id)
      queryClient.setQueryData<Habit[]>(habitListKey, without)
      queryClient.setQueryData<Habit[]>(archivedListKey, without)
      void queryClient.invalidateQueries({ queryKey: habitsKey })
    },
  })
}

/**
 * Puts the habits in the list in the order of `ids` (PUT /habits/order).
 * The list shows the order at once and goes back to the server's if the
 * request fails, also when the list changed elsewhere (409).
 */
const orderKey = [...habitsKey, "order"]

/**
 * Saves the habits' order, shown at once. One request at a time (scope):
 * two moves sent together could reach the server out of order. The list
 * reloads, or goes back where a move failed, only once the last move is
 * saved: a reload between two moves would bring back the older order and
 * hide the newer one.
 */
export function useOrderHabits() {
  const queryClient = useQueryClient()
  const last = () => queryClient.isMutating({ mutationKey: orderKey }) === 1
  return useMutation({
    mutationKey: orderKey,
    scope: { id: "habit-order" },
    mutationFn: async (ids: number[]) => {
      await api.PUT("/api/v1/habits/order", { body: { ids } })
    },
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: habitListKey })
      const before = queryClient.getQueryData<Habit[]>(habitListKey)
      queryClient.setQueryData<Habit[]>(habitListKey, (list) =>
        list
          ? ids.flatMap((id) => list.filter((habit) => habit.id === id))
          : list
      )
      return { before }
    },
    onError: (_, __, context) => {
      if (last()) queryClient.setQueryData(habitListKey, context?.before)
    },
    onSettled: () => {
      if (last()) {
        void queryClient.invalidateQueries({ queryKey: habitListKey })
      }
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
      const without = (list: Habit[] | undefined) =>
        list?.filter((habit) => habit.id !== id)
      queryClient.setQueryData<Habit[]>(habitListKey, without)
      queryClient.setQueryData<Habit[]>(archivedListKey, without)
      void queryClient.invalidateQueries({ queryKey: habitsKey })
    },
  })
}

/**
 * A day of a habit and a mark to add (done) or take back (not done). For a
 * habit with target 1 that marks the day done or not; a quantity habit
 * goes up or down by one (#263).
 */
export type Mark = { habitId: number; day: string; done: boolean }

const markKey = [...habitsKey, "mark"] as const

/**
 * The server's refusals that mean the day is already as asked: at its
 * target (409), or with no mark to take back. A day with no mark is told
 * from a deleted habit, also a 404, by its code (`_HTTP` in
 * app/modules/habits/router.py).
 */
function alreadySo(error: unknown, done: boolean): boolean {
  if (!(error instanceof ApiError)) return false
  return done ? error.status === 409 : error.code === "mark_not_found"
}

/**
 * What came of a mark sent: the day's count after it where the answer
 * tells it (the POST's log), and whether the server refused it as already
 * so (at the target, or no mark to take back).
 */
export type MarkSaved = { count: number | null; already: boolean }

async function sendMark({ habitId, day, done }: Mark): Promise<MarkSaved> {
  const params = { path: { habit_id: habitId }, query: { log_date: day } }
  try {
    if (done) {
      const { data } = await api.POST("/api/v1/habits/{habit_id}/logs", {
        params,
      })
      return { count: data!.count, already: false }
    }
    await api.DELETE("/api/v1/habits/{habit_id}/logs", { params })
    return { count: null, already: false }
  } catch (error) {
    if (!alreadySo(error, done)) throw error
    return { count: done ? null : 0, already: true }
  }
}

/**
 * The habit with the day's count after the mark: the server's where it
 * said, else one less, or at least the target, which a 409 says it has. A
 * log's id is never shown.
 */
function withMark(habit: Habit, { day, done }: Mark, saved: MarkSaved) {
  const now = countOn(habit, day)
  const count = saved.count ?? (done ? Math.max(now, habit.target) : now - 1)
  const logs = habit.logs.filter((log) => log.log_date !== day)
  return {
    ...habit,
    logs:
      count > 0
        ? [...logs, { id: 0, log_date: day, count }].sort((a, b) =>
            a.log_date.localeCompare(b.log_date)
          )
        : logs,
  }
}

/** The history with the day's count of the habit, as the list now has it. */
function withHistoryCount(
  page: HabitHistoryPage,
  { habitId, day }: Mark,
  count: number
): HabitHistoryPage {
  if (day < page.start || day > page.end) return page
  return {
    ...page,
    habits: page.habits.map((habit) => {
      if (habit.habit_id !== habitId) return habit
      const days = habit.days.filter((item) => item.date !== day)
      return {
        ...habit,
        days:
          count > 0
            ? [...days, { date: day, count }].sort((a, b) =>
                a.date.localeCompare(b.date)
              )
            : days,
      }
    }),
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
    onSuccess: async (saved, mark) => {
      // A load that set out before the write would undo it on screen.
      await queryClient.cancelQueries({ queryKey: habitListKey })
      await queryClient.cancelQueries({ queryKey: historyKey })
      const list = queryClient.setQueryData<Habit[]>(habitListKey, (list) =>
        list?.map((habit) =>
          habit.id === mark.habitId ? withMark(habit, mark, saved) : habit
        )
      )
      const habit = list?.find((item) => item.id === mark.habitId)
      if (habit) {
        const count = countOn(habit, mark.day)
        queryClient.setQueryData<HabitHistoryPage>(
          historyKey,
          (page) => page && withHistoryCount(page, mark, count)
        )
      }
      void queryClient.invalidateQueries({ queryKey: habitListKey })
      void queryClient.invalidateQueries({ queryKey: historyKey })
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
