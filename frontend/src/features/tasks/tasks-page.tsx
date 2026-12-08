import { FunnelXIcon, KanbanIcon, ListIcon } from "lucide-react"
import { useMemo } from "react"
import { useParams, useSearchParams } from "react-router"

import { QueryState } from "@/components/query-state"
import { EmptyState, LoadingState } from "@/components/states"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useSettings } from "@/features/calendar/api"
import { dayStart, today } from "@/features/calendar/dates"
import {
  useBoardTasks,
  useProjectOptions,
  type Project,
} from "@/features/tasks/api"
import {
  COLUMNS,
  filteredProject,
  groupByStatus,
  matchesFilters,
  newTaskDefaults,
  parseFilters,
  type Filters,
  type Task,
} from "@/features/tasks/board"
import { KanbanBoard } from "@/features/tasks/kanban-board"
import { browserTimezone } from "@/features/tasks/task-card"
import { TaskDetailsSheet } from "@/features/tasks/task-details-sheet"
import { TaskFilters } from "@/features/tasks/task-filters"
import { TaskList } from "@/features/tasks/task-list"

type View = "board" | "list"

function BoardSkeleton() {
  return (
    <LoadingState label="Loading tasks">
      <div className="grid flex-1 items-start gap-4 md:grid-cols-3">
        {COLUMNS.map(({ status }) => (
          <div key={status} className="flex flex-col gap-2">
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ))}
      </div>
    </LoadingState>
  )
}

/** Writes the view and the filters into the URL, leaving defaults out. */
function toSearch(view: View, filters: Filters): URLSearchParams {
  const params = new URLSearchParams()
  if (view === "list") params.set("view", "list")
  if (filters.project !== null) params.set("project", String(filters.project))
  if (filters.priorities.length > 0) {
    params.set("priority", filters.priorities.join(","))
  }
  if (filters.overdue) params.set("due", "overdue")
  return params
}

/**
 * /tasks: the user's tasks as a Kanban board or a list. The view and the
 * filters live in the URL (?view=list&project=2&priority=1,2&due=overdue),
 * so a filtered board can be linked to and survives a reload. /tasks/:taskId opens a
 * task's details over it.
 */
export function TasksPage() {
  const { taskId } = useParams()
  const [params, setParams] = useSearchParams()
  const view: View = params.get("view") === "list" ? "list" : "board"
  const filters = parseFilters(params)
  const tasks = useBoardTasks()
  const projectOptions = useProjectOptions()
  const settings = useSettings()
  const tz = settings.data?.timezone
  // Which tasks are overdue depends on where the user's day starts, so that
  // filter waits for their settings; without them, the browser's day.
  const zone = tz ?? browserTimezone()
  const todayStart = dayStart(today(zone), zone)
  const zonePending = filters.overdue === true && settings.isPending

  // The server refuses a task in an archived or unknown project (409, 404):
  // the board says so instead of offering Add task.
  const target = filteredProject(filters, projectOptions.data)
  const addBlocked =
    target === "unknown"
      ? "This project does not exist: tasks cannot be added to it."
      : target?.status === "archived"
        ? `"${target.name}" is archived: tasks cannot be added to it.`
        : filters.overdue
          ? // A new task has no due date: the filter would hide it at once.
            "Turn off Overdue to add tasks."
          : undefined

  const projects = useMemo(
    () =>
      new Map<number, Project>(
        (projectOptions.data ?? []).map((project) => [project.id, project])
      ),
    [projectOptions.data]
  )

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
        <ToggleGroup
          aria-label="View"
          variant="outline"
          size="sm"
          value={[view]}
          onValueChange={(values: string[]) => {
            // A click on the pressed item would leave nothing selected.
            const next = values[0] as View | undefined
            if (next) setParams(toSearch(next, filters))
          }}
        >
          <ToggleGroupItem value="board">
            <KanbanIcon data-icon="inline-start" aria-hidden="true" />
            Board
          </ToggleGroupItem>
          <ToggleGroupItem value="list">
            <ListIcon data-icon="inline-start" aria-hidden="true" />
            List
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <TaskFilters
        filters={filters}
        projects={projectOptions.data}
        onChange={(next) => setParams(toSearch(view, next))}
      />
      {zonePending ? (
        <BoardSkeleton />
      ) : (
        <QueryState
          query={tasks}
          errorTitle="Could not load tasks"
          loading={<BoardSkeleton />}
        >
          {(list: Task[]) => {
            const columns = groupByStatus(
              list.filter((task) => matchesFilters(task, filters, todayStart))
            )
            const empty = COLUMNS.every(({ status }) => !columns[status].length)
            if (view === "board") {
              return (
                <>
                  {empty && list.length > 0 && (
                    // Three columns of "No tasks" would not say why.
                    <EmptyState
                      icon={FunnelXIcon}
                      title="No tasks match the filters"
                      className="flex-none p-4"
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setParams(
                            toSearch(view, { project: null, priorities: [] })
                          )
                        }
                      >
                        Clear filters
                      </Button>
                    </EmptyState>
                  )}
                  <KanbanBoard
                    tasks={list}
                    columns={columns}
                    projects={projects}
                    tz={tz}
                    newTaskDefaults={newTaskDefaults(filters)}
                    addBlocked={addBlocked}
                  />
                </>
              )
            }
            return empty ? (
              <EmptyState
                icon={ListIcon}
                title={
                  list.length ? "No tasks match the filters" : "No tasks yet"
                }
              />
            ) : (
              <TaskList columns={columns} projects={projects} tz={tz} />
            )
          }}
        </QueryState>
      )}
      <TaskDetailsSheet
        taskId={taskId}
        tz={zone}
        projects={projectOptions.data}
      />
    </main>
  )
}
