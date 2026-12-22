import { FolderIcon, PlusIcon, SearchIcon } from "lucide-react"
import { cn } from "cn"
import {
  memo,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"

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
import { openTasksOf } from "@/features/canvas/project-sections"
import type { Project } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import { ProjectLabel } from "@/features/tasks/task-card"

/** The drag type of a task from the panel (HTML5 drag, spike-213 4). */
export const TASK_DRAG_TYPE = "application/x-taskflow-task"
/** The drag type of a project from the panel's Projects tab (#219). */
export const PROJECT_DRAG_TYPE = "application/x-taskflow-project"

type Tab = "tasks" | "projects"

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
  /** The projects that have a section on this canvas. */
  projectsOnCanvas: ReadonlySet<number>
  /** Puts a project section on the canvas, in the middle of the view. */
  onAddProject(project: Project): void
}

/**
 * The panel's Projects tab (#219, spec 6.4): the active projects, each with
 * how many of its open tasks are not on the canvas. Dragging a project onto
 * the canvas, or its + button, makes a section of it.
 */
function ProjectsTab({
  tasks,
  projects,
  onCanvas,
  projectsOnCanvas,
  onAddProject,
}: {
  tasks: Task[] | undefined
  projects: Project[] | undefined
  onCanvas: ReadonlySet<number>
  projectsOnCanvas: ReadonlySet<number>
  onAddProject(project: Project): void
}) {
  const active = (projects ?? []).filter((p) => p.status === "active")
  if (projects === undefined) {
    return <p className="text-sm text-muted-foreground">Loading projects…</p>
  }
  return (
    <>
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Active projects · {active.length}
      </p>
      {active.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No active projects. Make one in Projects.
        </p>
      ) : (
        <ul aria-label="Active projects" className="flex flex-col gap-2">
          {active.map((project) => {
            const open = openTasksOf(tasks ?? [], project.id, onCanvas).length
            return (
              <li
                key={project.id}
                draggable
                // The + button does the same without dragging.
                title="Drag onto the canvas to make a section of this project"
                onDragStart={(event) => {
                  event.dataTransfer.setData(
                    PROJECT_DRAG_TYPE,
                    String(project.id)
                  )
                  event.dataTransfer.effectAllowed = "copy"
                }}
                className="flex cursor-grab items-start gap-2 rounded-lg border bg-background p-2 text-sm active:cursor-grabbing"
              >
                <FolderIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  // The project's own colour, chosen by the user.
                  style={project.color ? { color: project.color } : undefined}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="font-medium wrap-break-word">
                    {project.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {open === 1
                      ? "1 open task not on the canvas"
                      : `${open} open tasks not on the canvas`}
                    {projectsOnCanvas.has(project.id) &&
                      " · Has a section here"}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Add project section: ${project.name}`}
                  title="Add a section of this project"
                  onClick={() => onAddProject(project)}
                >
                  <PlusIcon aria-hidden="true" />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <p className="mt-auto pt-2 text-xs text-muted-foreground">
        Drag a project onto the canvas, or press +, to make a section of it. A
        task card dropped in it moves to that project.
      </p>
    </>
  )
}

/**
 * The editor's side panel (spec 5.3): the tasks not on this canvas yet,
 * with a search and filters by project and status. A task goes onto the
 * canvas by dragging it there, or by its "Add to canvas" button: no action
 * needs dragging only (spec 6.10).
 */
/**
 * Memoised (#228): the editor draws again on every pointer move of a drag,
 * and the panel's rows (every task not on the canvas) need not.
 */
export const TasksPanel = memo(function TasksPanel({
  tasks,
  failed,
  onCanvas,
  projects,
  onAdd,
  projectsOnCanvas,
  onAddProject,
}: TasksPanelProps) {
  const [filters, setFilters] = useState<PanelFilters>(defaultPanelFilters)
  const [tab, setTab] = useState<Tab>("tasks")
  const id = useId()
  const tabIds = { tasks: `${id}-tasks`, projects: `${id}-projects` }
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({
    tasks: null,
    projects: null,
  })
  function onTabKey(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
    event.preventDefault()
    const next = tab === "tasks" ? "projects" : "tasks"
    setTab(next)
    tabRefs.current[next]?.focus()
  }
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
      aria-labelledby={tabIds[tab]}
      className="flex w-72 shrink-0 flex-col border-r bg-card"
    >
      <div className="flex flex-col gap-2 border-b p-3">
        <div
          role="tablist"
          aria-label="Side panel"
          className="flex gap-1 rounded-lg bg-muted p-0.5"
          onKeyDown={onTabKey}
        >
          {(["tasks", "projects"] as const).map((t) => (
            <button
              key={t}
              ref={(el) => {
                tabRefs.current[t] = el
              }}
              id={tabIds[t]}
              type="button"
              role="tab"
              aria-selected={tab === t}
              aria-controls={`${id}-panel`}
              tabIndex={tab === t ? 0 : -1}
              onClick={() => setTab(t)}
              className={cn(
                "flex-1 rounded-md px-2 py-1 text-sm font-semibold text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                tab === t && "bg-background text-foreground shadow-xs"
              )}
            >
              {t === "tasks" ? "Tasks" : "Projects"}
            </button>
          ))}
        </div>
        {tab === "tasks" && (
          <>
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
                <NativeSelectOption value="all">
                  All projects
                </NativeSelectOption>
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
          </>
        )}
      </div>
      <div
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={tabIds[tab]}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
      >
        {tab === "projects" ? (
          <ProjectsTab
            tasks={tasks}
            projects={projects}
            onCanvas={onCanvas}
            projectsOnCanvas={projectsOnCanvas}
            onAddProject={onAddProject}
          />
        ) : failed ? (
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
})
