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
  type ClientRect,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core"
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { cn } from "cn"
import { GripVerticalIcon, MoreHorizontalIcon } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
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
import { boardKeyboardCoordinates } from "@/features/tasks/keyboard"
import { HANDLE_CLASS } from "@/components/drag-handle"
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

/** Each column's colour, beside its name: grey, teal, green. */
const COLUMN_DOT: Record<BoardStatus, string> = {
  todo: "bg-muted-foreground",
  in_progress: "bg-primary",
  done: "bg-green-600",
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
        "flex min-w-0 flex-col gap-2.5 rounded-2xl bg-muted/70 p-3 transition-colors",
        isOver && "bg-muted ring-2 ring-primary/30"
      )}
    >
      <header className="flex items-center gap-2 px-1 pt-0.5">
        <span
          aria-hidden="true"
          className={cn("size-2.5 shrink-0 rounded-full", COLUMN_DOT[status])}
        />
        <h2
          id={headingId}
          // Takes focus when a card moved here is hidden by the filters.
          tabIndex={-1}
          className="rounded-sm text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {title}
        </h2>
        <Badge
          variant="secondary"
          className="bg-card text-muted-foreground tabular-nums"
        >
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
  /**
   * Why tasks cannot be added here (the filter names an archived or an
   * unknown project), if they cannot.
   */
  addBlocked?: string
}

/** A move the server refused. */
type Failure = { taskId: number; title: string; error: Error }

/** A card's controls that keep focus when the card moves. */
const CONTROLS = ["menu", "handle", "link"] as const
type Control = (typeof CONTROLS)[number]

/**
 * The card's menu trigger (data-task-menu), drag handle (data-task-handle)
 * or title link (data-task-link).
 */
const controlOf = (taskId: number, control: Control) =>
  document.querySelector<HTMLElement>(`[data-task-${control}="${taskId}"]`)

/** The card's control that has focus; an item of its open menu counts as the menu. */
function focusedControl(taskId: number): Control | undefined {
  const focused = document.activeElement
  if (!focused) return undefined
  const open =
    controlOf(taskId, "menu")?.getAttribute("aria-expanded") === "true"
  if (open && focused.closest('[role="menu"]')) return "menu"
  return CONTROLS.find((name) => focused === controlOf(taskId, name))
}

/** Where a card's control gets focus back once the card is there. */
type Refocus = {
  task_id: number
  control: Control
  status: BoardStatus
  /** The card right above it; left out, anywhere in the column will do. */
  after_id?: number | null
}

function reached(columns: Columns, target: Refocus): boolean {
  const column = columns[target.status]
  const index = column.findIndex((task) => task.id === target.task_id)
  if (index < 0) return false
  if (target.after_id === undefined) return true
  return (index > 0 ? column[index - 1].id : null) === target.after_id
}

/** "A", "A and B", "A, B, and C". */
const titleList = new Intl.ListFormat("en", { type: "conjunction" })

/**
 * Where a dragged card's copy is over the board: its place on screen, which
 * follows the pointer, and the page's scroll, which moves the board under it.
 * The board has no scrolling of its own.
 */
type Place = { left: number; top: number; scrollX: number; scrollY: number }

const placeOf = ({ left, top }: ClientRect): Place => ({
  left,
  top,
  scrollX: window.scrollX,
  scrollY: window.scrollY,
})

/**
 * How far the copy went over the board from a to b in the direction from
 * one column to another, in px. The direction runs between the columns' top
 * left corners: across, as the columns stand side by side, or down the page
 * on a narrow screen, where they stand one under another.
 */
function towards(a: Place, b: Place, from: ClientRect, to: ClientRect) {
  const dx = to.left - from.left
  const dy = to.top - from.top
  const length = Math.hypot(dx, dy)
  if (length === 0) return 0
  const movedX = b.left + b.scrollX - (a.left + a.scrollX)
  const movedY = b.top + b.scrollY - (a.top + a.scrollY)
  return (movedX * dx + movedY * dy) / length
}

/**
 * How far the copy has to go toward the column a card just left before the
 * card goes back to it. The band between two columns where the nearest
 * target flips with the card is a few px across (5 px in the tests' layout,
 * more for a tall card) and runs up and down between them, so only a move
 * toward that column counts; 16 px is far less than a column's width.
 */
const SETTLE_DISTANCE = 16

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
  addBlocked,
}: KanbanBoardProps) {
  // The moves the server refused (the last one per card), until dismissed
  // or a new move starts. Queued moves can be refused one after another.
  const [failures, setFailures] = useState<Failure[]>([])
  // The move a card's menu or a keyboard drag just made, or the column a
  // refused move puts the card back in. In another column the card is a new
  // element: the control that had focus is gone with the old one.
  const refocus = useRef<Refocus | null>(null)
  // The column heading that has the focus in place of a card the filters
  // hid, and the card's control it stands for.
  const standIn = useRef<{
    task_id: number
    control: Control
    heading: HTMLElement
  } | null>(null)
  /** The heading, while it still has the focus in this card's place. */
  function standingFor(taskId: number) {
    const held = standIn.current
    return held?.task_id === taskId && held.heading === document.activeElement
      ? held
      : undefined
  }
  const move = useMoveTask({
    onFailure: (error, { task_id, title }, back) => {
      // Put back into another column, the card is a new element again. If
      // one of its controls has focus (the board does not show the card back
      // yet), it gets focus there. The column only: the card goes below its
      // old neighbour on the whole board, which the filters may hide. Put
      // back within its column the card stays the same element; the target
      // is then reached at the next render, with focus still in place.
      // So does a card the filters hid, with the heading in its place.
      const control = focusedControl(task_id) ?? standingFor(task_id)?.control
      if (back && control) {
        refocus.current = { task_id, control, status: back }
      }
      setFailures((list) => [
        ...list.filter((failure) => failure.taskId !== task_id),
        { taskId: task_id, title, error },
      ])
    },
  })
  const [preview, setPreviewState] = useState<Preview | null>(null)
  // The drag handlers read this: two events can come before a re-render.
  const latest = useRef<Preview | null>(null)
  function setPreview(next: Preview | null) {
    latest.current = next
    setPreviewState(next)
  }
  // The card's last move to another column: where its copy was over the
  // board then, and the column it left.
  const moved = useRef<{ at: Place; from: BoardStatus } | null>(null)

  /**
   * The target nearest to the card's copy by their corners. A card that
   * moves to another column changes the size of both, and the nearest target
   * can then be back in the column it left: halfway between two columns the
   * card went back and forth with the pointer still, until React stopped the
   * updates and the page broke (#143), and with the pointer moving slowly
   * through that band it went across with every move (#162). So the card
   * goes back to the column it left only once its copy has gone
   * SETTLE_DISTANCE toward that column (the pointer moves or the page
   * scrolls); until then it stays where it is. Targets in its own column and
   * in a third one are not held.
   */
  const collisionDetection: CollisionDetection = (args) => {
    const collisions = closestCorners(args)
    const last = moved.current
    const board = latest.current?.columns
    if (!last || !board || collisions.length === 0) return collisions
    const nearest = locate(board, collisions[0].id)
    const own = locate(board, args.active.id)
    if (!own || nearest?.status !== last.from) return collisions
    const from = args.droppableRects.get(columnId(own.status))
    const to = args.droppableRects.get(columnId(last.from))
    const gone =
      from && to ? towards(last.at, placeOf(args.collisionRect), from, to) : 0
    return gone >= SETTLE_DISTANCE ? collisions : [{ id: args.active.id }]
  }
  const sensors = useSensors(
    // A click on the title or the menu is not a drag.
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // A swipe scrolls the page; a press and hold picks the card up.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 200, tolerance: 5 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: boardKeyboardCoordinates })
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

  // Once the card is where refocus says, its control gets focus back if
  // focus was lost on the way. A card moved to a column where the filters
  // hide it (Done, with Overdue on) has no control there: the column's
  // heading takes the focus.
  useEffect(() => {
    const target = refocus.current
    if (!target) return
    const there = reached(shown, target)
    const hidden =
      !there &&
      byId.get(target.task_id)?.status === target.status &&
      !shown[target.status].some((task) => task.id === target.task_id)
    if (!there && !hidden) return
    // There only in a drop's preview, which still shows a card the filters
    // may hide once the move is in the cache: the target is kept till then.
    if (!preview || reached(columns, target)) refocus.current = null
    const lost =
      !document.activeElement ||
      document.activeElement === document.body ||
      standingFor(target.task_id) !== undefined
    if (!lost) return
    if (!hidden) {
      controlOf(target.task_id, target.control)?.focus()
      return
    }
    const heading = document.getElementById(`column-${target.status}`)
    if (!heading) return
    heading.focus()
    standIn.current = {
      task_id: target.task_id,
      control: target.control,
      heading,
    }
  })

  function projectOf(task: Task) {
    return task.project_id != null ? projects.get(task.project_id) : undefined
  }

  function onMove(task: Task, spot: Spot) {
    if (sameSpot(spot, moveOf(columns, task.id))) return
    refocus.current = { ...spot, task_id: task.id, control: "menu" }
    setFailures([])
    move.mutate({ ...spot, task_id: task.id, title: task.title })
  }

  function onDragStart({ active }: DragStartEvent) {
    const id = Number(active.id)
    moved.current = null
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
    const copy = active.rect.current.translated
    moved.current = copy && { at: placeOf(copy), from: from.status }
    setPreview({
      ...current,
      columns: moveInColumns(current.columns, current.activeId, to),
    })
  }

  function onDragEnd({ over, activatorEvent }: DragEndEvent) {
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
    const dropped = { ...preview, columns: final, dragging: false }
    setPreview(dropped)
    const task = byId.get(preview.activeId)!
    // dnd-kit gives the handle focus back a frame later; a refusal can come
    // before that, so the board keeps a target too. Not for a mouse or a
    // finger: focus stays where they left it.
    if (activatorEvent instanceof KeyboardEvent) {
      refocus.current = { ...spot, task_id: task.id, control: "handle" }
    }
    setFailures([])
    move.mutate(
      { ...spot, task_id: task.id, title: task.title },
      {
        // In case the cache never changed (no board loaded): drop the
        // preview, unless another drag has started since this drop.
        onSettled: () => {
          if (latest.current === dropped) setPreview(null)
        },
      }
    )
  }

  const titleOf = (id: UniqueIdentifier) =>
    `"${byId.get(Number(id))?.title ?? "task"}"`
  /** Where the card lands if dropped on target: "position 2 of 3 in Done". */
  const spotOf = (activeId: UniqueIdentifier, target: UniqueIdentifier) => {
    const at = locate(shown, target)
    if (!at) return "outside the board"
    const column = shown[at.status]
    const total =
      column.length + (column.some((task) => task.id === activeId) ? 0 : 1)
    const position = at.onCard ? at.index + 1 : total
    return `position ${position} of ${total} in ${columnTitle(at.status)}`
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Picked up ${titleOf(active.id)} at ${spotOf(active.id, active.id)}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${titleOf(active.id)} is at ${spotOf(active.id, over.id)}.`
        : `${titleOf(active.id)} is not over a column.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `Dropped ${titleOf(active.id)} at ${spotOf(active.id, over.id)}.`
        : `${titleOf(active.id)} was dropped outside the board and stays where it was.`,
    onDragCancel: ({ active }) =>
      `Moving ${titleOf(active.id)} was cancelled; it stays where it was.`,
  }

  return (
    <>
      {failures.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>
            Could not move{" "}
            {titleList.format(failures.map(({ title }) => `"${title}"`))}
          </AlertTitle>
          <AlertDescription>
            {failures.length === 1 ? (
              describeError(failures[0].error)
            ) : (
              <ul className="list-disc pl-4">
                {failures.map(({ taskId, title, error }) => (
                  <li key={taskId}>
                    "{title}": {describeError(error)}
                  </li>
                ))}
              </ul>
            )}
          </AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={() => setFailures([])}>
              Dismiss
            </Button>
          </AlertAction>
        </Alert>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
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
                status === "todo" && (
                  <QuickAdd defaults={newTaskDefaults} blocked={addBlocked} />
                )
              }
            >
              <SortableContext
                // The card's column for the arrow keys (boardKeyboardCoordinates).
                id={columnId(status)}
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
                // Look like the card it stands for, so the title stays put.
                handle={
                  <span className={HANDLE_CLASS}>
                    <GripVerticalIcon className="size-4" />
                  </span>
                }
                actions={
                  <span
                    className={cn(
                      buttonVariants({ variant: "ghost", size: "icon-sm" }),
                      "-my-1 shrink-0"
                    )}
                  >
                    <MoreHorizontalIcon />
                  </span>
                }
              />
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </>
  )
}
