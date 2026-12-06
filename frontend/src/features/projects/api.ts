import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import {
  projectOptionsKey,
  tasksKey,
  useProjectOptions,
  type Project,
} from "@/features/tasks/api"
import { api, type components } from "@/lib/api"

export type ProjectCreate = components["schemas"]["ProjectCreate"]
export type ProjectUpdate = components["schemas"]["ProjectUpdate"]

/**
 * Every query of projects starts with this key, the Tasks page's list of
 * project options too: invalidate it after a write.
 */
export const projectsKey = ["projects"] as const

export const projectKey = (id: number) =>
  [...projectsKey, "detail", id] as const

/** All the user's projects, archived ones too, in one page of up to 500. */
export const useProjects = useProjectOptions

/**
 * One project (GET /projects/{id}), for its page; null for an id that
 * cannot be one, which is not asked for. A project already in the list
 * shows at once while the request runs.
 */
export function useProject(id: number | null) {
  const queryClient = useQueryClient()
  return useQuery<Project, Error, Project, ReturnType<typeof projectKey>>({
    queryKey: projectKey(id ?? 0),
    queryFn: async ({ signal }): Promise<Project> => {
      const { data } = await api.GET("/api/v1/projects/{project_id}", {
        params: { path: { project_id: id! } },
        signal,
      })
      return data!
    },
    enabled: id !== null,
    placeholderData: () =>
      queryClient
        .getQueryData<Project[]>(projectOptionsKey)
        ?.find((project) => project.id === id),
  })
}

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

/**
 * Archives a project or restores it (PATCH /projects/{id} with its status).
 * The id comes with each call, so one hook serves a whole list.
 */
export function useSetProjectStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      id,
      status,
    }: {
      id: number
      status: Project["status"]
    }): Promise<Project> => {
      const { data } = await api.PATCH("/api/v1/projects/{project_id}", {
        params: { path: { project_id: id } },
        body: { status },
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

/**
 * Deletes a project (DELETE /projects/{id}). Its tasks stay, without a
 * project, so they reload with the projects. The project's own query is not
 * reloaded: its page, still on screen until it is left, would turn into
 * "Project not found".
 */
export function useDeleteProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: number) => {
      await api.DELETE("/api/v1/projects/{project_id}", {
        params: { path: { project_id: id } },
      })
    },
    onSuccess: (_, id) => {
      const own = projectKey(id)
      return Promise.all([
        queryClient.invalidateQueries({
          queryKey: projectsKey,
          predicate: ({ queryKey }) =>
            !own.every((part, index) => queryKey[index] === part),
        }),
        queryClient.invalidateQueries({ queryKey: tasksKey }),
      ])
    },
  })
}
