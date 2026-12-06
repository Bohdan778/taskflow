import type { ReactNode } from "react"

import { Badge } from "@/components/ui/badge"
import type { Project } from "@/features/tasks/api"
import { COLUMNS, type BoardStatus, type Columns } from "@/features/tasks/board"
import { TaskCard } from "@/features/tasks/task-card"

type ColumnProps = {
  status: BoardStatus
  title: string
  count: number
  /** Below the cards, e.g. the quick add form. */
  footer?: ReactNode
  children: ReactNode
}

function BoardColumn({ status, title, count, footer, children }: ColumnProps) {
  const headingId = `column-${status}`
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted/50 p-3"
    >
      <header className="flex items-center gap-2 px-1">
        <h2 id={headingId} className="text-sm font-semibold">
          {title}
        </h2>
        <Badge variant="secondary">
          {count}
          <span className="sr-only"> tasks</span>
        </Badge>
      </header>
      {children}
      {footer}
    </section>
  )
}

type KanbanBoardProps = {
  columns: Columns
  projects: ReadonlyMap<number, Project>
  tz?: string
}

/** The three columns of the board, side by side from md up, stacked below. */
export function KanbanBoard({ columns, projects, tz }: KanbanBoardProps) {
  return (
    <div className="grid flex-1 items-start gap-4 md:grid-cols-3">
      {COLUMNS.map(({ status, title }) => (
        <BoardColumn
          key={status}
          status={status}
          title={title}
          count={columns[status].length}
        >
          {columns[status].length === 0 ? (
            <p className="px-1 py-4 text-center text-sm text-muted-foreground">
              No tasks
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {columns[status].map((task) => (
                <li key={task.id}>
                  <TaskCard
                    task={task}
                    project={
                      task.project_id != null
                        ? projects.get(task.project_id)
                        : undefined
                    }
                    tz={tz}
                  />
                </li>
              ))}
            </ul>
          )}
        </BoardColumn>
      ))}
    </div>
  )
}
