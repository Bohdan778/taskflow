import { useMutation, useQueryClient } from "@tanstack/react-query"

import { tasksKey, useProjectOptions, type Project } from "@/features/tasks/api"
import { api, type components } from "@/lib/api"

export type ProjectCreate = components["schemas"]["ProjectCreate"]
export type ProjectUpdate = components["schemas"]["ProjectUpdate"]

/**
 * Every query of projects starts with this key, the Tasks page's list of
 * project options too: invalidate it after a write.
 */
export const projectsKey = ["projects"] as const

/** All the user's projects, archived ones too, in one page of up to 500. */
export const useProjects = useProjectOptions

/** Creates a project (POST /projects). */
export function useCreateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: ProjectCreate): Promise<Project> => {
      const { data } = await api.POST("/api/v1/projects", { body })
      return data!
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsKey }),
  })
}

/**
 * Saves changed fields of a project (PATCH /projects/{id}): only those it is
 * given. Tasks show their project's name and color, so they reload too.
 */
export function useUpdateProject(id: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: ProjectUpdate): Promise<Project> => {
      const { data } = await api.PATCH("/api/v1/projects/{project_id}", {
        params: { path: { project_id: id } },
        body,
      })
      return data!
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: projectsKey }),
        queryClient.invalidateQueries({ queryKey: tasksKey }),
      ]),
  })
}
