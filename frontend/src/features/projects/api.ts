import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"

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

/**
 * Reloads the projects after a write, all but the written one's own query,
 * which holds the server's answer already (or, after a delete, is dropped
 * once its page is left: reloaded while that page is still on screen, it
 * would turn into "Project not found"). Not awaited: the write is done once
 * the server answers, however long the reload takes.
 */
function reloadProjects(queryClient: QueryClient, id: number) {
  const own = projectKey(id)
  void queryClient.invalidateQueries({
    queryKey: projectsKey,
    predicate: ({ queryKey }) =>
      !own.every((part, index) => queryKey[index] === part),
  })
}

/**
 * Puts a changed project, as the server returned it, into its own query and
 * the list, so the change shows at once (an archived card is in the other
 * list before focus goes to its menu); then reloads the projects without
 * waiting. Not the tasks: they carry only the project's id, and take its
 * name, color and status from the projects.
 */
function storeProject(queryClient: QueryClient, project: Project) {
  const own = projectKey(project.id)
  // A load of it that set out before the write would bring it back as it
  // was: it is not reloaded below, so drop that load here.
  void queryClient.cancelQueries({ queryKey: own, exact: true })
  queryClient.setQueryData(own, project)
  queryClient.setQueryData<Project[]>(projectOptionsKey, (list) =>
    list?.map((item) => (item.id === project.id ? project : item))
  )
  reloadProjects(queryClient, project.id)
}

/** Creates a project (POST /projects). */
export function useCreateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: ProjectCreate): Promise<Project> => {
      const { data } = await api.POST("/api/v1/projects", { body })
      return data!
    },
    onSuccess: (project) => {
      // The list is in id order, and the new project's id is the highest.
      queryClient.setQueryData<Project[]>(projectOptionsKey, (list) =>
        list ? [...list, project] : list
      )
      reloadProjects(queryClient, project.id)
    },
  })
}

/**
 * Saves changed fields of a project (PATCH /projects/{id}): only those it is
 * given.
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
    onSuccess: (project) => storeProject(queryClient, project),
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
    onSuccess: (project) => storeProject(queryClient, project),
  })
}

/**
 * Drops a deleted project's own query, so that its page, opened again (a
 * bookmark, the history from before), does not show the project while the
 * server has yet to say it is gone. A page that shows it now keeps it until
 * it is left: dropped from under that page, it would load again and turn
 * into "Project not found" for a moment.
 */
function forgetProject(queryClient: QueryClient, id: number) {
  const cache = queryClient.getQueryCache()
  const query = cache.find({ queryKey: projectKey(id), exact: true })
  if (!query) return
  if (query.getObserversCount() === 0) {
    cache.remove(query)
    return
  }
  const unsubscribe = cache.subscribe((event) => {
    if (event.query !== query) return
    if (event.type === "removed") {
      unsubscribe()
    } else if (
      event.type === "observerRemoved" &&
      query.getObserversCount() === 0
    ) {
      unsubscribe()
      cache.remove(query)
    }
  })
}

/**
 * Deletes a project (DELETE /projects/{id}): it leaves the list at once,
 * and its own query once its page is not on screen.
 * Its tasks stay, without a project, so they reload with the projects.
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
      queryClient.setQueryData<Project[]>(projectOptionsKey, (list) =>
        list?.filter((project) => project.id !== id)
      )
      forgetProject(queryClient, id)
      reloadProjects(queryClient, id)
      void queryClient.invalidateQueries({ queryKey: tasksKey })
    },
  })
}
