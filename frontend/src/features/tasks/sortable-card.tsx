import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { cn } from "cn"
import { GripVerticalIcon } from "lucide-react"
import type { ComponentProps, KeyboardEventHandler } from "react"

import { TaskCard } from "@/features/tasks/task-card"

type SortableCardProps = ComponentProps<typeof TaskCard>

export const HANDLE_CLASS =
  "-my-0.5 -ml-1 flex size-6 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"

/**
 * A card that can be dragged. A mouse or a finger drags the whole card (a
 * click still opens the link); the keyboard drags with the handle: Space
 * or Enter picks the card up, arrows move it, Space drops, Escape cancels.
 */
export function SortableCard({ task, className, ...props }: SortableCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id })
  // dnd-kit types its listeners as plain functions.
  const { onKeyDown, ...pointerListeners } = listeners ?? {}
  const onHandleKeyDown = onKeyDown as KeyboardEventHandler | undefined

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="cursor-grab touch-manipulation"
      {...pointerListeners}
    >
      <TaskCard
        task={task}
        // The card stays in place, faded, while its copy follows the pointer.
        className={cn(isDragging && "opacity-40", className)}
        handle={
          <button
            ref={setActivatorNodeRef}
            type="button"
            className={HANDLE_CLASS}
            {...attributes}
            aria-label={`Drag "${task.title}"`}
            onKeyDown={onHandleKeyDown}
          >
            <GripVerticalIcon aria-hidden="true" className="size-4" />
          </button>
        }
        {...props}
      />
    </li>
  )
}
