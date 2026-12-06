import { FolderIcon, PlusIcon } from "lucide-react"
import { useMemo, useState } from "react"

import { QueryState } from "@/components/query-state"
import { EmptyState, LoadingState } from "@/components/states"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useProjects } from "@/features/projects/api"
import { ProjectActions } from "@/features/projects/project-actions"
import { ProjectCard, type TaskCounts } from "@/features/projects/project-card"
import { ProjectDialog } from "@/features/projects/project-dialog"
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
  onEdit,
}: {
  label: string
  projects: Project[]
  counts: Map<number, TaskCounts> | undefined
  onEdit(project: Project): void
}) {
  return (
    <ul aria-label={label} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {projects.map((project) => (
        <li key={project.id}>
          <ProjectCard
            project={project}
            counts={counts && (counts.get(project.id) ?? NO_TASKS)}
            actions={<ProjectActions project={project} onEdit={onEdit} />}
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
  // The dialog's project: "new" to create one, null while it is closed.
  const [dialog, setDialog] = useState<Project | "new" | null>(null)
  const [announcement, setAnnouncement] = useState("")

  const newProject = (
    <Button
      onClick={() => {
        setAnnouncement("")
        setDialog("new")
      }}
    >
      <PlusIcon data-icon="inline-start" aria-hidden="true" />
      New project
    </Button>
  )

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
        {newProject}
      </div>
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
                  onEdit={setDialog}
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
                    onEdit={setDialog}
                  />
                </section>
              )}
            </div>
          )
        }}
      </QueryState>
      {dialog && (
        <ProjectDialog
          project={dialog === "new" ? undefined : dialog}
          onClose={() => setDialog(null)}
          onSaved={(project, kind) => {
            setDialog(null)
            setAnnouncement(
              `${kind === "created" ? "Created" : "Saved"} "${project.name}"`
            )
          }}
        />
      )}
      {/* In the page from the start: a live region added with its text
          would not be read. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </main>
  )
}
