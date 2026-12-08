import type { components } from "@/lib/api"

/*
 * The Kanban board without React. The board is one list of the user's tasks
 * in the server's board order (GET /tasks?sort=position); a column is the
 * tasks of one status in that order. Moves are described the way
 * PATCH /tasks/reorder takes them: the column and the card right above.
 */

export type Task = components["schemas"]["TaskRead"]
export type BoardStatus = Exclude<
  components["schemas"]["TaskStatus"],
  "archived"
>

export const COLUMNS: readonly { status: BoardStatus; title: string }[] = [
  { status: "todo", title: "To do" },
  { status: "in_progress", title: "In progress" },
  { status: "done", title: "Done" },
]

export const BOARD_STATUSES: readonly BoardStatus[] = COLUMNS.map(
  (column) => column.status
)

export const PRIORITIES = [1, 2, 3, 4, 5] as const
/** What POST /tasks gives a task when the body has no priority. */
export const DEFAULT_PRIORITY = 3

export type Columns = Record<BoardStatus, Task[]>

/** Where a card goes: below after_id in the column, or at its top if null. */
export type Spot = { status: BoardStatus; after_id: number | null }
export type Move = Spot & { task_id: number }

export function isBoardStatus(status: string): status is BoardStatus {
  return (BOARD_STATUSES as readonly string[]).includes(status)
}

/** The columns of a board list, each in the list's order; archived left out. */
export function groupByStatus(tasks: Task[]): Columns {
  const columns: Columns = { todo: [], in_progress: [], done: [] }
  for (const task of tasks) {
    if (isBoardStatus(task.status)) columns[task.status].push(task)
  }
  return columns
}

/**
 * The board list after a move, as the server will order it: the task right
 * below after_id, or above the first task of the column when after_id is
 * null (at the end if the column is empty). Hidden tasks of the column stay
 * below the moved one, as on the server.
 */
export function applyMove(tasks: Task[], move: Move): Task[] {
  const moving = tasks.find((task) => task.id === move.task_id)
  if (!moving) return tasks
  const rest = tasks.filter((task) => task.id !== move.task_id)
  const moved = { ...moving, status: move.status }
  const found =
    move.after_id !== null
      ? rest.findIndex((task) => task.id === move.after_id)
      : rest.findIndex((task) => task.status === move.status)
  // An anchor that is gone, or an empty column: the end of the list.
  const index =
    found < 0 ? rest.length : move.after_id !== null ? found + 1 : found
  return [...rest.slice(0, index), moved, ...rest.slice(index)]
}

/**
 * The board list with one task back in the column it had in before (the
 * board before it moved), and everything else as it is now: the moves made
 * since and the tasks added stay. The task goes right below the nearest card
 * that was above it then and is in that column still, or at the top.
 * That is close to the server's order, not always the same: a card moved
 * into the column since, right below that neighbour, goes above the task
 * on the server but below it here.
 */
export function putBack(tasks: Task[], before: Task[], taskId: number): Task[] {
  const was = before.find((task) => task.id === taskId)
  if (!was || !isBoardStatus(was.status)) return tasks
  const column = before.filter((task) => task.status === was.status)
  const stayed = new Set(
    tasks.filter((task) => task.status === was.status).map((task) => task.id)
  )
  const above = column
    .slice(0, column.indexOf(was))
    .findLast((task) => stayed.has(task.id))
  return applyMove(tasks, {
    task_id: taskId,
    status: was.status,
    after_id: above?.id ?? null,
  })
}

/** The board list with the task's new version in its place; as is without it. */
export function replaceTask(tasks: Task[], task: Task): Task[] {
  if (!tasks.some((other) => other.id === task.id)) return tasks
  return tasks.map((other) => (other.id === task.id ? task : other))
}

function columnOf(columns: Columns, taskId: number): BoardStatus | undefined {
  return BOARD_STATUSES.find((status) =>
    columns[status].some((task) => task.id === taskId)
  )
}

/** The columns with the card taken out of its column and put at to.index. */
export function moveInColumns(
  columns: Columns,
  taskId: number,
  to: { status: BoardStatus; index: number }
): Columns {
  const from = columnOf(columns, taskId)
  if (from === undefined) return columns
  const moving = columns[from].find((task) => task.id === taskId)!
  const next: Columns = { ...columns }
  next[from] = columns[from].filter((task) => task.id !== taskId)
  const target = [...next[to.status]]
  target.splice(to.index, 0, { ...moving, status: to.status })
  next[to.status] = target
  return next
}

/** Where the card is in the columns, as a spot for PATCH /tasks/reorder. */
export function moveOf(columns: Columns, taskId: number): Spot {
  const status = columnOf(columns, taskId)!
  const index = columns[status].findIndex((task) => task.id === taskId)
  return { status, after_id: index > 0 ? columns[status][index - 1].id : null }
}

export function sameSpot(a: Spot, b: Spot): boolean {
  return a.status === b.status && a.after_id === b.after_id
}

/** Board filters from the URL: ?project=<id>|none&priority=1,3&due=overdue. */
export type Filters = {
  /** A project id, "none" for tasks without one, null for any. */
  project: number | "none" | null
  /** Shown priorities; empty means all. */
  priorities: number[]
  /** Only open tasks due before today, as the dashboard counts them. */
  overdue?: boolean
}

function positiveInt(value: string): number | null {
  return /^[1-9]\d*$/.test(value) ? Number(value) : null
}

export function parseFilters(params: URLSearchParams): Filters {
  const project = params.get("project")
  const priorities = (params.get("priority") ?? "")
    .split(",")
    .map(positiveInt)
    .filter(
      (p): p is number =>
        p !== null && (PRIORITIES as readonly number[]).includes(p)
    )
  return {
    project:
      project === "none" ? "none" : project ? positiveInt(project) : null,
    priorities: [...new Set(priorities)].sort((a, b) => a - b),
    ...(params.get("due") === "overdue" && { overdue: true }),
  }
}

/** todayStart: when the user's today began; a due time before it is overdue. */
export function matchesFilters(
  task: Task,
  filters: Filters,
  todayStart: Date = new Date()
): boolean {
  if (filters.overdue) {
    const open = task.status === "todo" || task.status === "in_progress"
    if (!open || !task.due_at || new Date(task.due_at) >= todayStart) {
      return false
    }
  }
  const project = task.project_id ?? null
  if (filters.project === "none" && project !== null) return false
  if (typeof filters.project === "number" && project !== filters.project) {
    return false
  }
  return (
    filters.priorities.length === 0 ||
    filters.priorities.includes(task.priority)
  )
}

/** What the project filter needs to know of a project. */
type ProjectRef = { id: number; status: string }

/**
 * The project the filter names: the project, "unknown" if the user has no
 * such project (an old or edited link), or null if the filter names none or
 * the projects have not loaded yet.
 */
export function filteredProject<P extends ProjectRef>(
  filters: Filters,
  projects: readonly P[] | undefined
): P | "unknown" | null {
  if (typeof filters.project !== "number" || !projects) return null
  return projects.find((p) => p.id === filters.project) ?? "unknown"
}

/**
 * Fields for a task created on a filtered board, so it does not vanish:
 * the filtered project, and a priority the filter shows (the default if it
 * does, else the highest one shown; 1 is the highest).
 */
export function newTaskDefaults(filters: Filters): {
  project_id?: number
  priority: number
} {
  const shown =
    filters.priorities.length === 0 ||
    filters.priorities.includes(DEFAULT_PRIORITY)
  return {
    ...(typeof filters.project === "number" && { project_id: filters.project }),
    priority: shown ? DEFAULT_PRIORITY : Math.min(...filters.priorities),
  }
}
