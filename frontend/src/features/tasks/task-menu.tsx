import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  MoreHorizontalIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  COLUMNS,
  type BoardStatus,
  type Columns,
  type Spot,
  type Task,
} from "@/features/tasks/board"

type TaskMenuProps = {
  task: Task
  status: BoardStatus
  /** The columns as shown: moves are relative to the visible cards. */
  columns: Columns
  onMove(spot: Spot): void
}

/**
 * The card's menu: the same moves as dragging, for a pointer that cannot
 * drag (WCAG 2.5.7) and as a plain alternative to keyboard dragging.
 */
export function TaskMenu({ task, status, columns, onMove }: TaskMenuProps) {
  const column = columns[status]
  const index = column.findIndex((card) => card.id === task.id)
  const above = index >= 2 ? column[index - 2].id : null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="-my-1 shrink-0"
            aria-label={`Actions for "${task.title}"`}
            data-task-menu={task.id}
          />
        }
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-44"
        // The menu opens in a portal, but React events still bubble through
        // it to the card's drag listeners: a press held on an item would
        // pick the card up.
        onMouseDown={(event) => event.stopPropagation()}
        onTouchStart={(event) => event.stopPropagation()}
      >
        {(index > 0 || index < column.length - 1) && (
          <>
            <DropdownMenuGroup>
              {index > 0 && (
                <DropdownMenuItem
                  onClick={() => onMove({ status, after_id: above })}
                >
                  <ArrowUpIcon aria-hidden="true" />
                  Move up
                </DropdownMenuItem>
              )}
              {index < column.length - 1 && (
                <DropdownMenuItem
                  onClick={() =>
                    onMove({ status, after_id: column[index + 1].id })
                  }
                >
                  <ArrowDownIcon aria-hidden="true" />
                  Move down
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuGroup>
          {COLUMNS.filter((other) => other.status !== status).map((other) => (
            <DropdownMenuItem
              key={other.status}
              onClick={() =>
                onMove({
                  status: other.status,
                  after_id: columns[other.status].at(-1)?.id ?? null,
                })
              }
            >
              <ArrowRightIcon aria-hidden="true" />
              Move to {other.title}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
