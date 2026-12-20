/**
 * Which tasks the editor's side panel lists (spec 5.3): those not on this
 * canvas yet, narrowed by the search and the two filters.
 */
import type { Task } from "@/features/tasks/board"

export type PanelStatus = "open" | "all" | "todo" | "in_progress" | "done"
/** "all", "none" (tasks without a project) or a project's id. */
export type PanelProject = "all" | "none" | number

export type PanelFilters = {
  query: string
  project: PanelProject
  status: PanelStatus
}

export const defaultPanelFilters: PanelFilters = {
  query: "",
  project: "all",
  status: "open",
}

function statusFits(task: Task, status: PanelStatus): boolean {
  if (status === "all") return true
  if (status === "open") {
    return task.status === "todo" || task.status === "in_progress"
  }
  return task.status === status
}

/** The panel's tasks in the order given (the board's). */
export function panelTasks(
  tasks: readonly Task[],
  onCanvas: ReadonlySet<number>,
  { query, project, status }: PanelFilters
): Task[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return tasks.filter((task) => {
    if (onCanvas.has(task.id) || !statusFits(task, status)) return false
    if (project === "none" && task.project_id != null) return false
    if (typeof project === "number" && task.project_id !== project) return false
    const title = task.title.toLocaleLowerCase()
    return words.every((word) => title.includes(word))
  })
}
