import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import {
  applyMove,
  BOARD_STATUSES,
  type Move,
  type Task,
} from "@/features/tasks/board"
import { api, type components } from "@/lib/api"

export type Project = components["schemas"]["ProjectRead"]

/** Every query of tasks starts with this key: invalidate it after a write. */
export const tasksKey = ["tasks"] as const
export const boardKey = [...tasksKey, "board"] as const
export const projectOptionsKey = ["projects", "options"] as const

/** The most projects GET /projects returns in one page. */
const PROJECT_OPTIONS_LIMIT = 500

/**
 * The board: the user's tasks in the three columns, in board order. All of
 * them, without a limit: filters are applied on the page, so a move can name
 * the card above it whatever the filter hides.
 */
export function useBoardTasks() {
  return useQuery({
    queryKey: boardKey,
    queryFn: async ({ signal }): Promise<Task[]> => {
      const { data } = await api.GET("/api/v1/tasks", {
        params: { query: { status: [...BOARD_STATUSES], sort: "position" } },
        signal,
      })
      return data!
    },
  })
}

/** The user's projects, archived ones too: their tasks still show their name. */
export function useProjectOptions() {
  return useQuery({
    queryKey: projectOptionsKey,
    queryFn: async ({ signal }): Promise<Project[]> => {
      const { data } = await api.GET("/api/v1/projects", {
        params: { query: { limit: PROJECT_OPTIONS_LIMIT } },
        signal,
      })
      return data!
    },
  })
}

export const moveKey = [...tasksKey, "move"] as const

/** A move plus the task's title, for the error message. */
export type MoveRequest = Move & { title: string }

/**
 * Moves a card (PATCH /tasks/reorder). The board shows the move at once;
 * if the server refuses, the board goes back to how it was. Once no move is
 * left in flight the tasks are reloaded for the positions the server chose:
 * reloading after each one would put back cards that a later move has
 * already moved on screen. Moves reach the server one at a time, in order.
 */
export function useMoveTask() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: moveKey,
    // One at a time: a move can name a card an earlier move put in place
    // (after_id), so the server must get them in order. onMutate still runs
    // at once, so a waiting move is on screen already.
    scope: { id: "tasks-move" },
    mutationFn: async ({ task_id, status, after_id }: MoveRequest) => {
      const { data } = await api.PATCH("/api/v1/tasks/reorder", {
        body: { task_id, status, after_id },
      })
      return data!
    },
    onMutate: async (move) => {
      // A reload in flight would overwrite the move with the old board.
      await queryClient.cancelQueries({ queryKey: boardKey })
      const previous = queryClient.getQueryData<Task[]>(boardKey)
      if (previous) {
        queryClient.setQueryData<Task[]>(boardKey, applyMove(previous, move))
      }
      return { previous }
    },
    onError: (_error, _move, context) => {
      if (context?.previous) {
        queryClient.setQueryData(boardKey, context.previous)
      }
    },
    onSettled: () => {
      // This move still counts as in flight here. The reload is not awaited:
      // the move is done once the server has answered, so a task created
      // during the reload reloads the board again (see useCreateTask).
      if (queryClient.isMutating({ mutationKey: moveKey }) === 1) {
        void queryClient.invalidateQueries({ queryKey: tasksKey })
      }
    },
  })
}

export type TaskCreate = components["schemas"]["TaskCreate"]

/**
 * Creates a task (POST /tasks). The server puts it at the end of To do,
 * so it is added there on the board as soon as the server answers.
 */
export function useCreateTask() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: TaskCreate) => {
      const { data } = await api.POST("/api/v1/tasks", { body })
      return data!
    },
    onSuccess: (created) => {
      queryClient.setQueryData<Task[]>(boardKey, (board) =>
        board ? [...board, created] : board
      )
      // A reload during a move would put back the card it is moving.
      if (queryClient.isMutating({ mutationKey: moveKey }) === 0) {
        return queryClient.invalidateQueries({ queryKey: tasksKey })
      }
    },
  })
}
