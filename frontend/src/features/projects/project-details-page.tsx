import { ArrowLeftIcon, FolderXIcon, KanbanIcon, ListIcon } from "lucide-react"
import { useMemo, useRef } from "react"
import { Link, useNavigate, useParams } from "react-router"

import { PageTitle } from "@/app/document-title"
import { QueryState } from "@/components/query-state"
import { EmptyState } from "@/components/states"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { useSettings } from "@/features/calendar/api"
import { useProject, useProjects } from "@/features/projects/api"
import { useProjectActions } from "@/features/projects/project-actions"
import { ProjectColor } from "@/features/projects/project-card"
import { useBoardTasks, type Project } from "@/features/tasks/api"
import { groupByStatus, type Task } from "@/features/tasks/board"
import { TaskList } from "@/features/tasks/task-list"
import { ApiError } from "@/lib/api"

/** A positive whole number as the route gives it, or null: no such project. */
function parseId(value: string | undefined): number | null {
  return value && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null
}

function BackLink() {
  return (
    <Link
      to="/projects"
      className={buttonVariants({ variant: "ghost", size: "sm" })}
    >
      <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
      Back to projects
    </Link>
  )
}

function NotFound() {
  return (
    <main className="flex flex-1 flex-col p-4 md:p-6">
      <PageTitle title="Project not found" />
      <EmptyState
        icon={FolderXIcon}
        level={1}
        title="Project not found"
        description="It may have been deleted, or the link is wrong."
        className="flex-1"
      >
        <BackLink />
      </EmptyState>
    </main>
  )
}

/** The project's tasks from the board, in the board's list view. */
function ProjectTasks({ project }: { project: Project }) {
  const tasks = useBoardTasks()
  const projects = useProjects()
  const tz = useSettings().data?.timezone
  const byId = useMemo(
    () =>
      new Map<number, Project>(
        (projects.data ?? [project]).map((item) => [item.id, item])
      ),
    [projects.data, project]
  )
  return (
    <QueryState query={tasks} errorTitle="Could not load tasks">
      {(list: Task[]) => {
        const own = list.filter((task) => task.project_id === project.id)
        return own.length === 0 ? (
          <EmptyState icon={ListIcon} title="No tasks in this project" />
        ) : (
          <TaskList columns={groupByStatus(own)} projects={byId} tz={tz} />
        )
      }}
    </QueryState>
  )
}

/**
 * /projects/:projectId: a project, with its tasks in a list and a link to
 * the board filtered by it. An id that cannot be a project, or one the
 * server does not know, is "Project not found".
 */
export function ProjectDetailsPage() {
  const id = parseId(useParams().projectId)
  const query = useProject(id)
  const navigate = useNavigate()
  const heading = useRef<HTMLHeadingElement>(null)
  const actions = useProjectActions({
    heading,
    // Replace: Back must not lead to the page of a project that is gone.
    onDeleted: (project) =>
      void navigate("/projects", {
        replace: true,
        state: { deleted: project.name },
      }),
  })

  if (
    id === null ||
    (query.error instanceof ApiError && query.error.status === 404)
  ) {
    return <NotFound />
  }

  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <div>
        <BackLink />
      </div>
      {actions.elements}
      <QueryState
        query={query}
        errorTitle="Could not load the project"
        errorLevel={1}
      >
        {(project: Project) => (
          <div className="flex flex-1 flex-col gap-6">
            <PageTitle title={project.name} />
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <ProjectColor color={project.color} className="size-4" />
                <h1
                  ref={heading}
                  tabIndex={-1}
                  className="min-w-0 text-2xl font-semibold tracking-tight wrap-break-word outline-none"
                >
                  {project.name}
                </h1>
                {project.status === "archived" && (
                  <Badge variant="secondary">Archived</Badge>
                )}
                <div className="ml-auto">{actions.menuFor(project)}</div>
              </div>
              {project.description && (
                <p className="max-w-prose whitespace-pre-line text-muted-foreground">
                  {project.description}
                </p>
              )}
            </div>
            <div>
              <Link
                to={`/tasks?project=${project.id}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <KanbanIcon data-icon="inline-start" aria-hidden="true" />
                Open on board
              </Link>
            </div>
            <section aria-label="Tasks" className="flex flex-1 flex-col">
              <ProjectTasks project={project} />
            </section>
          </div>
        )}
      </QueryState>
    </main>
  )
}
