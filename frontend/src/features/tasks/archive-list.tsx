import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { Project } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import {
  PriorityBadge,
  ProjectLabel,
  shortDate,
  TaskLink,
} from "@/features/tasks/task-card"
import { browserTimezone } from "@/lib/timezone"

type ArchiveListProps = {
  tasks: Task[]
  projects: ReadonlyMap<number, Project>
  tz?: string
}

/**
 * The archived tasks as a table, in the order given. A task opens its
 * details, where Status takes it out of the archive.
 */
export function ArchiveList({ tasks, projects, tz }: ArchiveListProps) {
  const zone = tz ?? browserTimezone()
  return (
    <Table aria-label="Archived tasks">
      <TableHeader>
        <TableRow>
          <TableHead>Title</TableHead>
          <TableHead>Result</TableHead>
          <TableHead>Priority</TableHead>
          <TableHead>Project</TableHead>
          <TableHead>Deadline</TableHead>
          <TableHead>Archived</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tasks.map((task) => {
          const project =
            task.project_id != null ? projects.get(task.project_id) : undefined
          return (
            <TableRow key={task.id}>
              <TableCell className="max-w-80 min-w-48 font-medium whitespace-normal">
                <TaskLink task={task} className="hover:underline" />
              </TableCell>
              <TableCell>{task.completed_at ? "Done" : "Not done"}</TableCell>
              <TableCell>
                <PriorityBadge priority={task.priority} />
              </TableCell>
              <TableCell className="max-w-48 text-muted-foreground">
                {project && <ProjectLabel project={project} />}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {task.due_at && shortDate(task.due_at, zone)}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {shortDate(task.updated_at, zone)}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
