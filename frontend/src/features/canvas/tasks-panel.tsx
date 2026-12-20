import { PlusIcon, SearchIcon } from "lucide-react"
import { useId, useMemo, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import {
  defaultPanelFilters,
  panelTasks,
  type PanelFilters,
  type PanelProject,
  type PanelStatus,
} from "@/features/canvas/panel"
import type { Project } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import { ProjectLabel } from "@/features/tasks/task-card"

/** The drag type of a task from the panel (HTML5 drag, spike-213 4). */
export const TASK_DRAG_TYPE = "application/x-taskflow-task"

const STATUS_OPTIONS: { value: PanelStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "done", label: "Done" },
  { value: "all", label: "All statuses" },
]

type TasksPanelProps = {
  /** The board's tasks; undefined while they load. */
  tasks: Task[] | undefined
  /** Whether the tasks failed to load. */
  failed: boolean
  onCanvas: ReadonlySet<number>
  projects: Project[] | undefined
  /** Puts the task on the canvas, in the middle of the view. */
  onAdd(task: Task): void
}

/**
 * The editor's side panel (spec 5.3): the tasks not on this canvas yet,
 * with a search and filters by project and status. A task goes onto the
 * canvas by dragging it there, or by its "Add to canvas" button: no action
 * needs dragging only (spec 6.10).
 */
export function TasksPanel({
  tasks,
  failed,
  onCanvas,
  projects,
  onAdd,
}: TasksPanelProps) {
  const [filters, setFilters] = useState<PanelFilters>(defaultPanelFilters)
  const headingId = useId()
  const shown = useMemo(
    () => panelTasks(tasks ?? [], onCanvas, filters),
    [tasks, onCanvas, filters]
  )
  const projectById = useMemo(
    () => new Map((projects ?? []).map((p) => [p.id, p])),
    [projects]
  )
  const activeProjects = (projects ?? []).filter((p) => p.status === "active")

  return (
    <aside
      aria-labelledby={headingId}
      className="flex w-72 shrink-0 flex-col border-r bg-card"
    >
      <div className="flex flex-col gap-2 border-b p-3">
        <h2 id={headingId} className="text-sm font-semibold">
          Tasks
        </h2>
        <div className="relative">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search tasks"
            placeholder="Search tasks"
            value={filters.query}
            onChange={(event) =>
              setFilters((f) => ({ ...f, query: event.target.value }))
            }
            className="pl-8"
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <NativeSelect
            aria-label="Project"
            value={String(filters.project)}
            onChange={(event) => {
              const value = event.target.value
              const project: PanelProject =
                value === "all" || value === "none" ? value : Number(value)
              setFilters((f) => ({ ...f, project }))
            }}
          >
            <NativeSelectOption value="all">All projects</NativeSelectOption>
            <NativeSelectOption value="none">No project</NativeSelectOption>
            {activeProjects.map((p) => (
              <NativeSelectOption key={p.id} value={String(p.id)}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label="Status"
            value={filters.status}
            onChange={(event) =>
              setFilters((f) => ({
                ...f,
                status: event.target.value as PanelStatus,
              }))
            }
          >
            {STATUS_OPTIONS.map((o) => (
              <NativeSelectOption key={o.value} value={o.value}>
                {o.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            Could not load tasks.
          </p>
        ) : tasks === undefined ? (
          <p className="text-sm text-muted-foreground">Loading tasks…</p>
        ) : (
          <>
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Not on this canvas · {shown.length}
            </p>
            {shown.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {panelTasks(tasks, onCanvas, {
                  ...defaultPanelFilters,
                  status: "all",
                }).length === 0
                  ? "Every task is on this canvas."
                  : "No tasks match."}
              </p>
            ) : (
              <ul
                aria-label="Tasks not on this canvas"
                className="flex flex-col gap-2"
              >
                {shown.map((task) => {
                  const project =
                    task.project_id != null
                      ? projectById.get(task.project_id)
                      : undefined
                  return (
                    <li
                      key={task.id}
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.setData(
                          TASK_DRAG_TYPE,
                          String(task.id)
                        )
                        event.dataTransfer.effectAllowed = "copy"
                      }}
                      className="flex cursor-grab items-start gap-2 rounded-lg border bg-background p-2 text-sm active:cursor-grabbing"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-medium wrap-break-word">
                          {task.title}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {project ? (
                            <ProjectLabel project={project} />
                          ) : (
                            "No project"
                          )}
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Add to canvas: ${task.title}`}
                        title="Add to canvas"
                        onClick={() => onAdd(task)}
                      >
                        <PlusIcon aria-hidden="true" />
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
            <p className="mt-auto pt-2 text-xs text-muted-foreground">
              Drag a task onto the canvas, or press + to add it to the middle of
              the view.
            </p>
          </>
        )}
      </div>
    </aside>
  )
}
