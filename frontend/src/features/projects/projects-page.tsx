import { FolderIcon, PlusIcon } from "lucide-react"
import { useEffect, useMemo, useRef, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router"

import { QueryState } from "@/components/query-state"
import { EmptyState, LoadingState } from "@/components/states"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useProjects } from "@/features/projects/api"
import { useProjectActions } from "@/features/projects/project-actions"
import { ProjectCard, type TaskCounts } from "@/features/projects/project-card"
import { useBoardTasks, type Project } from "@/features/tasks/api"

function ProjectsSkeleton() {
  return (
    <LoadingState label="Loading projects">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((key) => (
          <Skeleton key={key} className="h-28 w-full" />
        ))}
      </div>
    </LoadingState>
  )
}

/** Tasks on the board per project and status. */
function useTaskCounts(): Map<number, TaskCounts> | undefined {
  const tasks = useBoardTasks()
  return useMemo(() => {
    if (!tasks.data) return undefined
    const counts = new Map<number, TaskCounts>()
    for (const task of tasks.data) {
      if (task.project_id == null) continue
      const status = task.status
      if (status !== "todo" && status !== "in_progress" && status !== "done") {
        continue
      }
      let row = counts.get(task.project_id)
      if (!row) {
        row = { todo: 0, in_progress: 0, done: 0 }
        counts.set(task.project_id, row)
      }
      row[status] += 1
    }
    return counts
  }, [tasks.data])
}

const NO_TASKS: TaskCounts = { todo: 0, in_progress: 0, done: 0 }

function ProjectGrid({
  label,
  projects,
  counts,
  menuFor,
}: {
  label: string
  projects: Project[]
  counts: Map<number, TaskCounts> | undefined
  menuFor(project: Project): ReactNode
}) {
  return (
    <ul aria-label={label} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {projects.map((project) => (
        <li key={project.id}>
          <ProjectCard
            project={project}
            counts={counts && (counts.get(project.id) ?? NO_TASKS)}
            actions={menuFor(project)}
          />
        </li>
      ))}
    </ul>
  )
}

/**
 * /projects: the user's projects as cards, active ones first and archived
 * ones under their own heading, each with its tasks counted per column.
 */
export function ProjectsPage() {
  const projects = useProjects()
  const counts = useTaskCounts()
  const heading = useRef<HTMLHeadingElement>(null)
  const actions = useProjectActions({ heading })
  const { announce } = actions
  const location = useLocation()
  const navigate = useNavigate()

  // A project deleted on its own page: say so here, where it led. After
  // mounting, so the status region is there before its text; the state is
  // then dropped, so a reload does not say it again.
  const deletedName = (location.state as { deleted?: string } | null)?.deleted
  useEffect(() => {
    if (deletedName === undefined) return
    const timer = setTimeout(() => {
      announce(`Deleted "${deletedName}"`)
      void navigate(".", { replace: true, state: null })
    })
    return () => clearTimeout(timer)
  }, [deletedName, announce, navigate])

  const newProject = (
    <Button onClick={actions.openNew}>
      <PlusIcon data-icon="inline-start" aria-hidden="true" />
      New project
    </Button>
  )

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight outline-none"
        >
          Projects
        </h1>
        {newProject}
      </div>
      {actions.elements}
      <QueryState
        query={projects}
        errorTitle="Could not load projects"
        loading={<ProjectsSkeleton />}
        isEmpty={(list) => list.length === 0}
        empty={
          <EmptyState
            icon={FolderIcon}
            title="No projects yet"
            description="Group your tasks into projects."
          />
        }
      >
        {(list: Project[]) => {
          const active = list.filter((project) => project.status === "active")
          const archived = list.filter(
            (project) => project.status === "archived"
          )
          return (
            <div className="flex flex-col gap-8">
              {active.length > 0 ? (
                <ProjectGrid
                  label="Active projects"
                  projects={active}
                  counts={counts}
                  menuFor={actions.menuFor}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  No active projects
                </p>
              )}
              {archived.length > 0 && (
                <section
                  aria-labelledby="archived-projects"
                  className="flex flex-col gap-4"
                >
                  <h2
                    id="archived-projects"
                    className="text-lg font-semibold tracking-tight"
                  >
                    Archived
                  </h2>
                  <ProjectGrid
                    label="Archived projects"
                    projects={archived}
                    counts={counts}
                    menuFor={actions.menuFor}
                  />
                </section>
              )}
            </div>
          )
        }}
      </QueryState>
    </main>
  )
}
