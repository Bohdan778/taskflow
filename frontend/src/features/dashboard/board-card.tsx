import { Badge } from "@/components/ui/badge"
import type { Dashboard } from "@/features/dashboard/api"
import {
  CardLink,
  DashboardCard,
  ItemRow,
} from "@/features/dashboard/dashboard-card"
import { COLUMNS } from "@/features/tasks/board"

/** The Kanban columns in short: each column's count and its first cards. */
export function BoardCard({ data }: { data: Dashboard }) {
  return (
    <DashboardCard
      title="Board"
      action={<CardLink to="/tasks">Open board</CardLink>}
    >
      <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
        {COLUMNS.map(({ status, title }) => {
          const column = data.board.find((c) => c.status === status)
          return (
            <div key={status} className="flex min-w-0 flex-col gap-1">
              <h3 className="flex items-center gap-2 px-2 text-sm font-medium">
                <span>{title}</span>
                <Badge variant="secondary">{column?.total ?? 0}</Badge>
              </h3>
              {column && column.tasks.length > 0 && (
                <ul className="flex flex-col">
                  {column.tasks.map((task) => (
                    <ItemRow
                      key={task.id}
                      to={`/tasks/${task.id}`}
                      title={task.title}
                    />
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </DashboardCard>
  )
}
