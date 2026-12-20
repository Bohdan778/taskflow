import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"

import { api, ApiError, type components } from "@/lib/api"

export type Canvas = components["schemas"]["CanvasRead"]
export type CanvasCreate = components["schemas"]["CanvasCreate"]
export type CanvasUpdate = components["schemas"]["CanvasUpdate"]

/**
 * The list of canvases (GET /canvases). The editor's own query, from #217,
 * is ["tasks", "canvas", id] (spec 10), so a change of a task reloads it.
 */
export const canvasesKey = ["canvases"] as const

/** Last changed first, as the server lists them. */
function byUpdated(list: Canvas[]): Canvas[] {
  return [...list].sort(
    (a, b) =>
      new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime() ||
      b.id - a.id
  )
}

/**
 * Puts the server's answer to a write into the list at once (or, with
 * `remove`, takes the canvas out), then reloads the list without waiting:
 * the write is done once the server answers, however long the reload takes.
 */
function storeCanvas(
  queryClient: QueryClient,
  change: { canvas: Canvas } | { remove: number }
) {
  // A load that set out before the write would bring the old list back.
  void queryClient.cancelQueries({ queryKey: canvasesKey })
  queryClient.setQueryData<Canvas[]>(canvasesKey, (list) => {
    if (!list) return list
    if ("remove" in change) return list.filter((c) => c.id !== change.remove)
    const others = list.filter((c) => c.id !== change.canvas.id)
    return byUpdated([...others, change.canvas])
  })
  void queryClient.invalidateQueries({ queryKey: canvasesKey })
}

/**
 * After a write that failed: a 404 means the canvas was deleted elsewhere
 * (another tab), so its card leaves the list now, not at the next reload.
 */
function forgetIfGone(queryClient: QueryClient, id: number, error: unknown) {
  if (error instanceof ApiError && error.status === 404) {
    storeCanvas(queryClient, { remove: id })
  }
}

/** The user's canvases, last changed first. */
export function useCanvases() {
  return useQuery({
    queryKey: canvasesKey,
    queryFn: async ({ signal }): Promise<Canvas[]> => {
      const { data } = await api.GET("/api/v1/canvases", { signal })
      return data!
    },
  })
}

/** Creates a canvas (POST /canvases). */
export function useCreateCanvas() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: CanvasCreate): Promise<Canvas> => {
      const { data } = await api.POST("/api/v1/canvases", { body })
      return data!
    },
    onSuccess: (canvas) => storeCanvas(queryClient, { canvas }),
  })
}

/** Saves a canvas's name and description (PATCH /canvases/{id}). */
export function useUpdateCanvas(id: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: CanvasUpdate): Promise<Canvas> => {
      const { data } = await api.PATCH("/api/v1/canvases/{canvas_id}", {
        params: { path: { canvas_id: id } },
        body,
      })
      return data!
    },
    onSuccess: (canvas) => storeCanvas(queryClient, { canvas }),
    onError: (error) => forgetIfGone(queryClient, id, error),
  })
}

/**
 * Copies a canvas with all its items (POST /canvases/{id}/duplicate): the
 * copy, "<name> (copy)", is new and so comes first.
 */
export function useDuplicateCanvas() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: number): Promise<Canvas> => {
      const { data } = await api.POST(
        "/api/v1/canvases/{canvas_id}/duplicate",
        {
          params: { path: { canvas_id: id } },
        }
      )
      return data!
    },
    onSuccess: (canvas) => storeCanvas(queryClient, { canvas }),
    onError: (error, id) => forgetIfGone(queryClient, id, error),
  })
}

/**
 * Deletes a canvas with its items (DELETE /canvases/{id}); tasks stay. A 404
 * (deleted in another tab) is done too: the canvas is gone either way.
 */
export function useDeleteCanvas() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: number) => {
      try {
        await api.DELETE("/api/v1/canvases/{canvas_id}", {
          params: { path: { canvas_id: id } },
        })
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
    },
    onSuccess: (_, id) => storeCanvas(queryClient, { remove: id }),
  })
}

export type CanvasDetail = components["schemas"]["CanvasDetail"]
export type CanvasChanges = components["schemas"]["CanvasChanges"]
export type CanvasChangesResult = components["schemas"]["CanvasChangesResult"]

/**
 * One canvas in the editor (GET /canvases/{id}). The key starts with
 * ["tasks"] (spec 10): every write of a task in the app reloads it, so its
 * cards show the task as it is now, and a deleted task's card is gone.
 */
export const canvasKey = (id: number) => ["tasks", "canvas", id] as const

export function useCanvas(id: number | null) {
  return useQuery({
    queryKey: canvasKey(id ?? 0),
    enabled: id !== null,
    queryFn: async ({ signal }): Promise<CanvasDetail> => {
      const { data } = await api.GET("/api/v1/canvases/{canvas_id}", {
        params: { path: { canvas_id: id! } },
        signal,
      })
      return data!
    },
    // Back on the tab, the canvas may have changed in another one (spec 6.9).
    refetchOnWindowFocus: "always",
  })
}

/** One batch of the editor's changes (POST /canvases/{id}/changes). */
export async function sendCanvasChanges(
  id: number,
  body: CanvasChanges
): Promise<CanvasChangesResult> {
  const { data } = await api.POST("/api/v1/canvases/{canvas_id}/changes", {
    params: { path: { canvas_id: id } },
    body,
  })
  return data!
}
