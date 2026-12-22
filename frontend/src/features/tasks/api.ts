import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutationState,
  type QueryClient,
} from "@tanstack/react-query"

import {
  applyMove,
  BOARD_STATUSES,
  isBoardStatus,
  putBack,
  replaceTask,
  type BoardStatus,
  type Move,
  type Task,
} from "@/features/tasks/board"
import { scheduleKey } from "@/features/calendar/api"
import { api, ApiError, type components, type paths } from "@/lib/api"

export type Project = components["schemas"]["ProjectRead"]

/** Every query of tasks starts with this key: invalidate it after a write. */
export const tasksKey = ["tasks"] as const
export const boardKey = [...tasksKey, "board"] as const
export const projectOptionsKey = ["projects", "options"] as const
export const taskKey = (id: number) => [...tasksKey, "detail", id] as const

/** The most projects GET /projects returns in one page. */
const PROJECT_OPTIONS_LIMIT = 500

/** The most tasks GET /tasks returns at once (TASKS_PAGE_MAX, #329). */
export const TASKS_PAGE = 500
/** A guard against a server that never says the list has ended. */
const MAX_PAGES = 100

type TaskQuery = NonNullable<
  paths["/api/v1/tasks"]["get"]["parameters"]["query"]
>

/**
 * Every task matching the query, read page by page (the server returns at
 * most TASKS_PAGE at once, #329): until a page comes back short or the
 * tasks read reach X-Total-Count. A task that moves between pages while
 * they load is kept once; the next reload (every write of a task makes one)
 * picks up any it missed.
 */
export async function listAllTasks(
  query: Omit<TaskQuery, "limit" | "offset">,
  signal?: AbortSignal
): Promise<Task[]> {
  const seen = new Set<number>()
  const all: Task[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, response } = await api.GET("/api/v1/tasks", {
      params: {
        query: { ...query, limit: TASKS_PAGE, offset: page * TASKS_PAGE },
      },
      signal,
    })
    for (const task of data!) {
      if (!seen.has(task.id)) {
        seen.add(task.id)
        all.push(task)
      }
    }
    const total = Number(response.headers.get("X-Total-Count") ?? NaN)
    if (data!.length < TASKS_PAGE || all.length >= total) break
  }
  return all
}

/**
 * The board: the user's tasks in the three columns, in board order. All of
 * them, page by page: filters are applied on the page, so a move can name
 * the card above it whatever the filter hides.
 */
export function useBoardTasks() {
  return useQuery({
    queryKey: boardKey,
    queryFn: ({ signal }): Promise<Task[]> =>
      listAllTasks({ status: [...BOARD_STATUSES], sort: "position" }, signal),
  })
}

export const archiveKey = [...tasksKey, "archive"] as const

/**
 * The archived tasks, the latest archived first. The server archives tasks
 * finished on an earlier day and open ones whose deadline day is over, in
 * the user's timezone; the user can also archive a task themselves.
 */
export function useArchivedTasks(enabled = true) {
  return useQuery({
    queryKey: archiveKey,
    enabled,
    queryFn: ({ signal }): Promise<Task[]> =>
      listAllTasks({ status: ["archived"], sort: "-updated_at" }, signal),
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

/**
 * The moves of useMoveTask, and nothing else: its onError reads the other
 * moves' variables and context from the mutation cache as MoveState.
 */
export const moveKey = [...tasksKey, "move"] as const

/** A move plus the task's title, for the error message. */
export type MoveRequest = Move & { title: string }

/** The board before the move, to put the card back if the server refuses. */
type MoveContext = { previous: Task[] | undefined }
type MoveState = MutationState<Task, Error, MoveRequest, MoveContext>

/**
 * Moves a card (PATCH /tasks/reorder). The board shows the move at once;
 * if the server refuses, the card goes back to where it was at once, and
 * the moves made after it stay on screen (the order around it may differ
 * from the server's a little until the reload).
 * Once no move is left in flight the tasks are reloaded for the positions
 * the server chose:
 * reloading after each one would put back cards that a later move has
 * already moved on screen. Moves reach the server one at a time, in order.
 *
 * onFailure hears of every move the server refuses, with the column the
 * card goes back to (none if a later move of the card keeps it where that
 * one puts it). It runs before the board shows the card back: TanStack
 * Query tells the board of the new data on a later tick (its default
 * notifyManager scheduler, setTimeout 0; do not change it). The
 * mutation's own error state follows only the latest move: the first of
 * two queued moves failing would go unseen.
 */
export function useMoveTask({
  onFailure,
}: {
  onFailure?(error: Error, move: MoveRequest, back?: BoardStatus): void
} = {}) {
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
    onMutate: async (move): Promise<MoveContext> => {
      // A reload in flight would overwrite the move with the old board.
      await queryClient.cancelQueries({ queryKey: boardKey })
      const previous = queryClient.getQueryData<Task[]>(boardKey)
      if (previous) {
        queryClient.setQueryData<Task[]>(boardKey, applyMove(previous, move))
      }
      return { previous }
    },
    onError: (error, move, context) => {
      const previous = context?.previous
      let back: BoardStatus | undefined
      if (previous) {
        // The moves still waiting behind this one (they all came later).
        const later = queryClient
          .getMutationCache()
          .findAll({ mutationKey: moveKey, status: "pending" })
          .map((mutation) => mutation.state as MoveState)
          .filter((state) => state.variables !== move)
        // Only this card goes back: the board as it was before this move
        // lacks the moves made after it and the tasks added since. A later
        // move of the same card puts it where it was moved last instead.
        if (!later.some((state) => state.variables?.task_id === move.task_id)) {
          queryClient.setQueryData<Task[]>(boardKey, (board) =>
            board ? putBack(board, previous, move.task_id) : board
          )
          const status = previous.find((t) => t.id === move.task_id)?.status
          if (status && isBoardStatus(status)) back = status
        }
        // The later moves' boards had this card moved: put it back there
        // too, so a later refusal puts its card back next to it, close to
        // the server's order (see putBack; the reload after the last move
        // settles it). The context objects are changed in place: their own
        // onError gets the same object, so keep them plain and mutable.
        // From the card's own next move on, those boards have it where that
        // move puts it, as the server will.
        for (const state of later) {
          if (state.context) {
            state.context.previous &&= putBack(
              state.context.previous,
              previous,
              move.task_id
            )
          }
          if (state.variables?.task_id === move.task_id) break
        }
      }
      onFailure?.(error, move, back)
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
 *
 * By default the mutation ends once every tasks query has reloaded. With
 * `waitForReload: false` it ends as soon as the task is on the board and
 * the reload goes on behind (the canvas's Quick Create, #220, needs only
 * the board).
 */
export function useCreateTask({
  waitForReload = true,
}: { waitForReload?: boolean } = {}) {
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
        const reload = queryClient.invalidateQueries({ queryKey: tasksKey })
        if (waitForReload) return reload
      }
    },
  })
}

export type TaskUpdate = components["schemas"]["TaskUpdate"]
export type TaskStatus = components["schemas"]["TaskStatus"]

/**
 * One task (GET /tasks/{id}), for its details. A task already on the board
 * shows at once while the request runs.
 */
export function useTask(id: number) {
  const queryClient = useQueryClient()
  return useQuery<Task, Error, Task, ReturnType<typeof taskKey>>({
    queryKey: taskKey(id),
    queryFn: async ({ signal }): Promise<Task> => {
      const { data } = await api.GET("/api/v1/tasks/{task_id}", {
        params: { path: { task_id: id } },
        signal,
      })
      return data!
    },
    placeholderData: () =>
      queryClient
        .getQueryData<Task[]>(boardKey)
        ?.find((task) => task.id === id),
  })
}

/**
 * Puts a task the server just saved into the caches: its details and its
 * card on the board. Then the other task queries are reloaded, unless a move
 * is in flight (a reload would put back the card it is moving, see
 * useMoveTask). The task's own details are not: the server just sent them.
 * The reload is not awaited, so a save is done once the server has answered.
 */
function storeTask(queryClient: QueryClient, task: Task) {
  const details = taskKey(task.id)
  queryClient.setQueryData(details, task)
  queryClient.setQueryData<Task[]>(boardKey, (board) =>
    board ? replaceTask(board, task) : board
  )
  if (queryClient.isMutating({ mutationKey: moveKey }) === 0) {
    void queryClient.invalidateQueries({
      queryKey: tasksKey,
      predicate: ({ queryKey }) =>
        !details.every((part, index) => queryKey[index] === part),
    })
  }
}

/** Saves changed fields of a task (PATCH /tasks/{id}): only those it is given. */
export function useUpdateTask(id: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: TaskUpdate) => {
      const { data } = await api.PATCH("/api/v1/tasks/{task_id}", {
        params: { path: { task_id: id } },
        body,
      })
      return data!
    },
    onSuccess: (task) => storeTask(queryClient, task),
  })
}

/**
 * Moves a task to a project, or to none (PATCH /tasks/{id} with project_id
 * only), for the task named in each call: a card dropped in a canvas's
 * project section and its Undo (#219). A 409 means the project is archived.
 */
export function useChangeTaskProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      taskId,
      projectId,
    }: {
      taskId: number
      projectId: number | null
    }) => {
      const { data } = await api.PATCH("/api/v1/tasks/{task_id}", {
        params: { path: { task_id: taskId } },
        body: { project_id: projectId },
      })
      return data!
    },
    onSuccess: (task) => storeTask(queryClient, task),
  })
}

/**
 * Changes only the status (PATCH /tasks/{id}/status): "Mark as done" and
 * back. The server records the change and sets completed_at.
 */
export function useSetTaskStatus(id: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (status: TaskStatus) => {
      const { data } = await api.PATCH("/api/v1/tasks/{task_id}/status", {
        params: { path: { task_id: id } },
        body: { status },
      })
      return data!
    },
    onSuccess: (task) => storeTask(queryClient, task),
  })
}

/**
 * Deletes a task (DELETE /tasks/{id}); its attached files go with it. A 404
 * counts as done: the task is gone either way. Its card leaves the board
 * and the archive at once, the other task queries reload, as after any
 * write, and so does the calendar: an event linked to the task loses the
 * link. The task's own queries (details, attachments) are not reloaded:
 * the open panel would turn into Task not found before it closes. Drop
 * them with forgetTask once the panel is gone.
 *
 * `id` is the task to delete; without it, each mutate names its own task
 * (the canvas's Undo of Quick Create, #220).
 */
export function useDeleteTask(id?: number) {
  const queryClient = useQueryClient()
  return useMutation({
    // The task given to mutate, or else the hook's own.
    mutationFn: async (taskId?: number) => {
      const target = taskId ?? id
      if (target === undefined) throw new Error("No task to delete")
      try {
        await api.DELETE("/api/v1/tasks/{task_id}", {
          params: { path: { task_id: target } },
        })
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
    },
    onSuccess: (_, taskId) => {
      const deleted = (taskId ?? id)!
      void queryClient.cancelQueries({
        queryKey: taskKey(deleted),
        exact: true,
      })
      queryClient.setQueryData<Task[]>(boardKey, (board) =>
        board?.filter((task) => task.id !== deleted)
      )
      queryClient.setQueryData<Task[]>(archiveKey, (archive) =>
        archive?.filter((task) => task.id !== deleted)
      )
      const own = [taskKey(deleted), attachmentsKey(deleted)]
      // A reload during a move would put back the card it is moving.
      if (queryClient.isMutating({ mutationKey: moveKey }) === 0) {
        void queryClient.invalidateQueries({
          queryKey: tasksKey,
          predicate: ({ queryKey }) =>
            !own.some((key) =>
              key.every((part, index) => queryKey[index] === part)
            ),
        })
      }
      void queryClient.invalidateQueries({ queryKey: scheduleKey })
    },
  })
}

/**
 * Drops a deleted task's own queries, once nothing shows them: with an
 * observer left, the query would load again and answer Task not found.
 * Opening the task again then asks the server, which says it is gone.
 */
export function forgetTask(queryClient: QueryClient, id: number) {
  queryClient.removeQueries({ queryKey: taskKey(id), exact: true })
  queryClient.removeQueries({ queryKey: attachmentsKey(id), exact: true })
}

export type Attachment = components["schemas"]["AttachmentRead"]

export const attachmentsKey = (taskId: number) =>
  [...tasksKey, "attachments", taskId] as const

/** The files attached to a task, oldest first. */
export function useAttachments(taskId: number) {
  return useQuery({
    queryKey: attachmentsKey(taskId),
    queryFn: async ({ signal }): Promise<Attachment[]> => {
      const { data } = await api.GET("/api/v1/tasks/{task_id}/attachments", {
        params: { path: { task_id: taskId } },
        signal,
      })
      return data!
    },
  })
}

/**
 * Uploads a file (POST /tasks/{id}/attachments): the body is the file
 * itself, its name goes in ?filename=. The server checks the type and size.
 */
export function useUploadAttachment(taskId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (file: File) => {
      const { data } = await api.POST("/api/v1/tasks/{task_id}/attachments", {
        params: { path: { task_id: taskId }, query: { filename: file.name } },
        // The schema says string (binary); fetch sends the File as it is.
        body: file as unknown as string,
        bodySerializer: (body) => body,
        headers: { "Content-Type": "application/octet-stream" },
      })
      return data!
    },
    onSuccess: (attachment) => {
      queryClient.setQueryData<Attachment[]>(attachmentsKey(taskId), (list) =>
        list ? [...list, attachment] : list
      )
    },
  })
}

export function useDeleteAttachment(taskId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (attachmentId: number) => {
      await api.DELETE("/api/v1/tasks/{task_id}/attachments/{attachment_id}", {
        params: { path: { task_id: taskId, attachment_id: attachmentId } },
      })
      return attachmentId
    },
    onSuccess: (attachmentId) => {
      queryClient.setQueryData<Attachment[]>(attachmentsKey(taskId), (list) =>
        list?.filter((attachment) => attachment.id !== attachmentId)
      )
    },
  })
}

/**
 * Downloads a file: fetched with the session's token (a plain link would
 * not carry it), then saved through a temporary object URL.
 */
export async function downloadAttachment(attachment: Attachment) {
  const { data } = await api.GET(
    "/api/v1/tasks/{task_id}/attachments/{attachment_id}/download",
    {
      params: {
        path: { task_id: attachment.task_id, attachment_id: attachment.id },
      },
      parseAs: "blob",
    }
  )
  const url = URL.createObjectURL(data as Blob)
  const link = document.createElement("a")
  link.href = url
  link.download = attachment.filename
  link.rel = "noopener"
  document.body.append(link)
  link.click()
  link.remove()
  // After the click has handed the file to the browser.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
