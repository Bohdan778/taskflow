import { useQuery } from "@tanstack/react-query"

import { BOARD_STATUSES, type Task } from "@/features/tasks/board"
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
