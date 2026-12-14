import { CheckIcon } from "lucide-react"
import { useId } from "react"
import { Link } from "react-router"

import { useSetTaskStatus } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import { describeError } from "@/lib/api/errors"
import { cn } from "cn"

/**
 * An open task in a dashboard list: a round button that marks it done, then
 * its title (a link to its details) and when it is due. Once done, the
 * dashboard reloads and the task leaves the list.
 */
export function TaskDoneRow({
  task,
  meta,
  metaClassName,
}: {
  task: Task
  meta: string
  metaClassName?: string
}) {
  const setStatus = useSetTaskStatus(task.id)
  const errorId = useId()
  // Done stays shown until the reload takes the task off the list.
  const pending = setStatus.isPending || setStatus.isSuccess

  return (
    <li className="flex flex-col">
      <div className="flex items-center">
        {/* 44 px to tap; the circle inside is what shows. */}
        <button
          type="button"
          aria-label={`Mark ${task.title} as done`}
          aria-describedby={setStatus.isError ? errorId : undefined}
          disabled={pending}
          onClick={() => setStatus.mutate("done")}
          className="group/done flex size-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className={cn(
              "flex size-5 items-center justify-center rounded-full border-2 border-muted-foreground/50 text-primary transition-colors group-hover/done:border-primary",
              pending && "border-primary bg-primary text-primary-foreground"
            )}
          >
            <CheckIcon
              strokeWidth={3}
              className={cn(
                "size-3 opacity-0 transition-opacity group-hover/done:opacity-100",
                pending && "opacity-100"
              )}
            />
          </span>
        </button>
        <Link
          to={`/tasks/${task.id}`}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="min-w-0 truncate font-medium">{task.title}</span>
          <span
            className={cn(
              "ml-auto shrink-0 text-muted-foreground tabular-nums",
              metaClassName
            )}
          >
            {meta}
          </span>
        </Link>
      </div>
      {setStatus.isError && (
        <p id={errorId} role="alert" className="pl-11 text-sm text-destructive">
          {describeError(setStatus.error)}
        </p>
      )}
    </li>
  )
}
