import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core"
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { cn } from "cn"
import { useRef, useState, type ReactNode } from "react"

import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  useMoveTask,
  type Project,
  type TaskCreate,
} from "@/features/tasks/api"
import {
  BOARD_STATUSES,
  COLUMNS,
  moveInColumns,
  moveOf,
  sameSpot,
  type BoardStatus,
  type Columns,
  type Spot,
  type Task,
} from "@/features/tasks/board"
import { QuickAdd } from "@/features/tasks/quick-add"
import { SortableCard } from "@/features/tasks/sortable-card"
import { TaskCard } from "@/features/tasks/task-card"
import { TaskMenu } from "@/features/tasks/task-menu"
import { describeError } from "@/lib/api/errors"

const COLUMN_ID_PREFIX = "column:"
const columnId = (status: BoardStatus) => `${COLUMN_ID_PREFIX}${status}`
const columnTitle = (status: BoardStatus) =>
  COLUMNS.find((column) => column.status === status)!.title

/** A drop target (a card or an empty spot of a column) as a column and index. */
function locate(
  columns: Columns,
  id: UniqueIdentifier
): { status: BoardStatus; index: number; onCard: boolean } | null {
  if (typeof id === "string" && id.startsWith(COLUMN_ID_PREFIX)) {
    const status = id.slice(COLUMN_ID_PREFIX.length) as BoardStatus
    return { status, index: columns[status].length, onCard: false }
  }
  for (const status of BOARD_STATUSES) {
    const index = columns[status].findIndex((task) => task.id === id)
    if (index >= 0) return { status, index, onCard: true }
  }
  return null
}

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
  // The whole column takes drops, so an empty one does too.
  const { setNodeRef, isOver } = useDroppable({ id: columnId(status) })
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-xl bg-muted/50 p-3 transition-colors",
        isOver && "bg-muted"
      )}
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
  /** The whole board as loaded, filters not applied. */
  tasks: Task[]
  /** The columns as shown, filters applied. */
  columns: Columns
  projects: ReadonlyMap<number, Project>
  tz?: string
  /** Fields of a task made with Add task, so the filters still show it. */
  newTaskDefaults: Omit<TaskCreate, "title">
}

/** A drag in progress, or a drop not yet in the cache. */
type Preview = {
  columns: Columns
  /** The board the preview was made from; a new one replaces the preview. */
  base: Task[]
  from: Spot
  activeId: number
  dragging: boolean
}

/**
 * The three columns of the board, side by side from md up, stacked below.
 * Cards move by dragging (mouse, touch or keyboard) or from their menu. A
 * move shows at once; if the server refuses it the card goes back and an
 * alert above the board says why.
 */
export function KanbanBoard({
  tasks,
  columns,
  projects,
  tz,
  newTaskDefaults,
}: KanbanBoardProps) {
  const move = useMoveTask()
  const [preview, setPreviewState] = useState<Preview | null>(null)
  // The drag handlers read this: two events can come before a re-render.
  const latest = useRef<Preview | null>(null)
  function setPreview(next: Preview | null) {
    latest.current = next
    setPreviewState(next)
  }
  const sensors = useSensors(
    // A click on the title or the menu is not a drag.
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // A swipe scrolls the page; a press and hold picks the card up.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 200, tolerance: 5 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  // After a drop the preview stays until the move reaches the cache (the
  // board changes), so the card does not jump back for a frame.
  // Only the state: the handlers' copy is replaced by the next drag start.
  if (preview && !preview.dragging && preview.base !== tasks) {
    setPreviewState(null)
  }
  const shown = preview?.columns ?? columns
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const active = preview ? byId.get(preview.activeId) : undefined

  function projectOf(task: Task) {
    return task.project_id != null ? projects.get(task.project_id) : undefined
  }

  function onMove(task: Task, spot: Spot) {
    if (sameSpot(spot, moveOf(columns, task.id))) return
    move.mutate({ ...spot, task_id: task.id, title: task.title })
  }

  function onDragStart({ active }: DragStartEvent) {
    const id = Number(active.id)
    setPreview({
      columns,
      base: tasks,
      from: moveOf(columns, id),
      activeId: id,
      dragging: true,
    })
  }

  /** Into another column: the card joins it at once, so its cards make room. */
  function onDragOver({ active, over }: DragOverEvent) {
    if (!over) return
    const current = latest.current
    if (!current) return
    const from = locate(current.columns, active.id)
    const to = locate(current.columns, over.id)
    if (!from || !to || from.status === to.status) return
    setPreview({
      ...current,
      columns: moveInColumns(current.columns, current.activeId, to),
    })
  }

  function onDragEnd({ over }: DragEndEvent) {
    const preview = latest.current
    if (!preview) return
    let final = preview.columns
    const from = locate(final, preview.activeId)
    const to = over ? locate(final, over.id) : null
    if (!over || !from || !to) {
      setPreview(null)
      return
    }
    if (to.onCard && to.status === from.status && to.index !== from.index) {
      final = moveInColumns(final, preview.activeId, to)
    }
    const spot = moveOf(final, preview.activeId)
    if (sameSpot(spot, preview.from)) {
      setPreview(null)
      return
    }
    setPreview({ ...preview, columns: final, dragging: false })
    const task = byId.get(preview.activeId)!
    move.mutate(
      { ...spot, task_id: task.id, title: task.title },
      // In case the cache never changed (no board loaded): drop the preview.
      { onSettled: () => setPreview(null) }
    )
  }

  const titleOf = (id: UniqueIdentifier) =>
    `"${byId.get(Number(id))?.title ?? "task"}"`
  const placeOf = (id: UniqueIdentifier) => {
    const at = preview ? locate(preview.columns, id) : null
    return at ? columnTitle(at.status) : "the board"
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Picked up ${titleOf(active.id)} in ${placeOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${titleOf(active.id)} is over ${
            locate(shown, over.id)?.onCard
              ? `${titleOf(over.id)} in ${placeOf(over.id)}`
              : placeOf(over.id)
          }.`
        : `${titleOf(active.id)} is not over a column.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `Dropped ${titleOf(active.id)} in ${placeOf(over.id)}.`
        : `${titleOf(active.id)} was dropped outside the board and stays where it was.`,
    onDragCancel: ({ active }) =>
      `Moving ${titleOf(active.id)} was cancelled; it stays where it was.`,
  }

  return (
    <>
      {move.isError && (
        <Alert variant="destructive">
          <AlertTitle>Could not move "{move.variables.title}"</AlertTitle>
          <AlertDescription>{describeError(move.error)}</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={() => move.reset()}>
              Dismiss
            </Button>
          </AlertAction>
        </Alert>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        accessibility={{ announcements }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => setPreview(null)}
      >
        <div className="grid flex-1 items-start gap-4 md:grid-cols-3">
          {COLUMNS.map(({ status, title }) => (
            <BoardColumn
              key={status}
              status={status}
              title={title}
              count={shown[status].length}
              footer={
                // New tasks start in To do (POST /tasks), at its end.
                status === "todo" && <QuickAdd defaults={newTaskDefaults} />
              }
            >
              <SortableContext
                items={shown[status].map((task) => task.id)}
                strategy={verticalListSortingStrategy}
              >
                {shown[status].length === 0 ? (
                  <p className="px-1 py-4 text-center text-sm text-muted-foreground">
                    No tasks
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {shown[status].map((task) => (
                      <SortableCard
                        key={task.id}
                        task={task}
                        project={projectOf(task)}
                        tz={tz}
                        actions={
                          <TaskMenu
                            task={task}
                            status={status}
                            columns={columns}
                            onMove={(spot) => onMove(task, spot)}
                          />
                        }
                      />
                    ))}
                  </ul>
                )}
              </SortableContext>
            </BoardColumn>
          ))}
        </div>
        <DragOverlay>
          {active && preview?.dragging && (
            // A picture of the card: not focusable, not read out twice.
            <div inert>
              <TaskCard
                task={active}
                project={projectOf(active)}
                tz={tz}
                titleId={`task-${active.id}-title-dragging`}
                className="cursor-grabbing shadow-lg"
              />
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </>
  )
}
