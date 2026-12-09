import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { Project } from "@/features/tasks/api"
import { COLUMNS, type Columns } from "@/features/tasks/board"
import {
  PriorityBadge,
  ProjectLabel,
  shortDate,
  TaskLink,
} from "@/features/tasks/task-card"
import { browserTimezone } from "@/lib/timezone"

type TaskListProps = {
  columns: Columns
  projects: ReadonlyMap<number, Project>
  tz?: string
}

/** The board as a table: To do, then In progress, then Done, each in board order. */
export function TaskList({ columns, projects, tz }: TaskListProps) {
  const zone = tz ?? browserTimezone()
  return (
    <Table aria-label="Tasks">
      <TableHeader>
        <TableRow>
          <TableHead>Title</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Priority</TableHead>
          <TableHead>Project</TableHead>
          <TableHead>Deadline</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {COLUMNS.flatMap(({ status, title }) =>
          columns[status].map((task) => {
            const project =
              task.project_id != null
                ? projects.get(task.project_id)
                : undefined
            return (
              <TableRow key={task.id}>
                <TableCell className="max-w-80 min-w-48 font-medium whitespace-normal">
                  <TaskLink task={task} className="hover:underline" />
                </TableCell>
                <TableCell>{title}</TableCell>
                <TableCell>
                  <PriorityBadge priority={task.priority} />
                </TableCell>
                <TableCell className="max-w-48 text-muted-foreground">
                  {project && <ProjectLabel project={project} />}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {task.due_at && shortDate(task.due_at, zone)}
                </TableCell>
              </TableRow>
            )
          })
        )}
      </TableBody>
    </Table>
  )
}
