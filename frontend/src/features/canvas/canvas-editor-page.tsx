/**
 * /canvas/:canvasId (and /canvas/:canvasId/tasks/:taskId with a task's
 * details open over it): the canvas editor with task cards, stage A3 of
 * docs/canvas/plan.md (#217).
 *
 * The cards are cardsOf(the canvas's items, the unsaved overlay); React
 * Flow gets them as controlled nodes. While a card is dragged or resized
 * the editor keeps its live place here, and hands the end result to the
 * CanvasSaver, which saves in batches (spec 6.9).
 */
import "@xyflow/react/dist/style.css"
import "./canvas-editor.css"

import { useQueryClient } from "@tanstack/react-query"
import {
  Background,
  BackgroundVariant,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  type NodeChange,
  type NodeTypes,
  type Viewport,
} from "@xyflow/react"
import {
  ArrowLeftIcon,
  CloudAlertIcon,
  CloudCheckIcon,
  LoaderCircleIcon,
  MapIcon,
  MinusIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  ScanIcon,
  ShapesIcon,
  XIcon,
} from "lucide-react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
} from "react"
import { Link, useLocation, useNavigate, useParams } from "react-router"

import { PageTitle } from "@/app/document-title"
import { QueryState } from "@/components/query-state"
import { EmptyState, LoadingState } from "@/components/states"
import { useTheme } from "@/components/theme-provider"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useSettings } from "@/features/calendar/api"
import { useCanvas, type CanvasDetail } from "@/features/canvas/api"
import { freeSpot } from "@/features/canvas/placement"
import { CanvasSaver, type SaverState } from "@/features/canvas/saver"
import {
  addCard,
  CARD_HEIGHT,
  CARD_MAX_WIDTH,
  CARD_MIN_WIDTH,
  CARD_WIDTH,
  cardsOf,
  changeCards,
  removeCards,
  type Geometry,
} from "@/features/canvas/sync"
import { TASK_DRAG_TYPE, TasksPanel } from "@/features/canvas/tasks-panel"
import { TaskCardNode, type TaskNode } from "@/features/canvas/task-node"
import {
  MAX_ZOOM,
  MIN_ZOOM,
  readViewport,
  storeViewport,
} from "@/features/canvas/viewport"
import {
  useBoardTasks,
  useProjectOptions,
  type Project,
} from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import { TaskDetailsSheet } from "@/features/tasks/task-details-sheet"
import {
  openedFromPageState,
  taskDetailsPath,
} from "@/features/tasks/task-details-route"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"
import { parseRouteId } from "@/lib/route-id"
import { SharedBlockerProvider, useSharedBlocker } from "@/lib/shared-blocker"
import { browserTimezone } from "@/lib/timezone"

const nodeTypes: NodeTypes = { task: TaskCardNode }

/** The page under a task's details: the canvas itself. */
export const canvasPage = (id: number) => `/canvas/${id}`

function BackLink() {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      render={<Link to="/canvas" />}
      aria-label="Back to canvases"
      title="Back to canvases"
    >
      <ArrowLeftIcon aria-hidden="true" />
    </Button>
  )
}

function NotFound() {
  return (
    <main className="flex flex-1 flex-col p-4 md:p-6">
      <PageTitle title="Canvas not found" />
      <EmptyState
        icon={ShapesIcon}
        level={1}
        title="Canvas not found"
        description="It may have been deleted, or the link is wrong."
        className="flex-1"
      >
        <Button variant="outline" render={<Link to="/canvas" />}>
          <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
          Back to canvases
        </Button>
      </EmptyState>
    </main>
  )
}

export function CanvasEditorPage() {
  const params = useParams()
  const id = parseRouteId(params.canvasId)
  const query = useCanvas(id)
  if (
    id === null ||
    (query.error instanceof ApiError && query.error.status === 404)
  ) {
    return <NotFound />
  }
  return (
    <QueryState
      query={query}
      errorTitle="Could not load the canvas"
      errorLevel={1}
      loading={<LoadingState label="Loading canvas…" className="flex-1" />}
    >
      {(detail: CanvasDetail) => (
        <SharedBlockerProvider>
          <ReactFlowProvider>
            <Editor
              key={id}
              canvasId={id}
              detail={detail}
              taskId={params.taskId}
            />
          </ReactFlowProvider>
        </SharedBlockerProvider>
      )}
    </QueryState>
  )
}

/** One CanvasSaver for the open canvas, and its state. */
function useCanvasSaver(
  canvasId: number,
  onDropped: (count: number) => void
): [CanvasSaver, SaverState] {
  const queryClient = useQueryClient()
  const [saver] = useState(() => new CanvasSaver({ canvasId, queryClient }))
  useEffect(() => {
    saver.setOnDropped(onDropped)
  })
  useEffect(() => {
    saver.start()
    return () => saver.dispose()
  }, [saver])
  const state = useSyncExternalStore(saver.subscribe, saver.getSnapshot)
  return [saver, state]
}

/** Each task by id: the newer of the canvas's copy and the board's. */
function useTasksById(detail: CanvasDetail, board: Task[] | undefined) {
  return useMemo(() => {
    const byId = new Map<number, Task>()
    for (const task of [...detail.tasks, ...(board ?? [])]) {
      const known = byId.get(task.id)
      if (!known || task.updated_at >= known.updated_at) byId.set(task.id, task)
    }
    return byId
  }, [detail.tasks, board])
}

type Live = Partial<Pick<Geometry, "x" | "y" | "width">>

function SaveIndicator({
  state,
  onRetry,
}: {
  state: SaverState
  onRetry(): void
}) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span
        role="status"
        className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        title={state.error ?? undefined}
      >
        {state.status === "saved" && (
          <>
            <CloudCheckIcon aria-hidden="true" className="size-4" />
            Saved
          </>
        )}
        {state.status === "saving" && (
          <>
            <LoaderCircleIcon
              aria-hidden="true"
              className="size-4 motion-safe:animate-spin"
            />
            Saving…
          </>
        )}
        {state.status === "error" && (
          <span className="flex min-w-0 items-center gap-1.5 text-destructive">
            <CloudAlertIcon aria-hidden="true" className="size-4 shrink-0" />
            <span className="font-medium whitespace-nowrap">Not saved</span>
            {state.error && (
              <span className="max-w-72 truncate">
                <span className="sr-only">: </span>
                {state.error}
              </span>
            )}
          </span>
        )}
      </span>
      {state.status === "error" && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  )
}

/** −, the zoom in %, +, Fit to screen and the minimap switch (spec 5.3). */
function ZoomControls({
  minimap,
  onMinimap,
}: {
  minimap: boolean
  onMinimap(): void
}) {
  const flow = useReactFlow()
  const zoom = useStore((s) => s.transform[2])
  const percent = Math.round(zoom * 100)
  return (
    <Panel
      position="bottom-right"
      className="!m-3 flex items-center gap-1 rounded-lg border bg-card p-1 shadow-xs"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom out"
        title="Zoom out"
        disabled={zoom <= MIN_ZOOM}
        onClick={() => void flow.zoomOut()}
      >
        <MinusIcon aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-14 tabular-nums"
        aria-label={`Zoom ${percent}%, reset to 100%`}
        title="Reset to 100%"
        onClick={() => void flow.zoomTo(1)}
      >
        {percent}%
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom in"
        title="Zoom in"
        disabled={zoom >= MAX_ZOOM}
        onClick={() => void flow.zoomIn()}
      >
        <PlusIcon aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Fit to screen"
        title="Fit to screen (Shift+1)"
        onClick={() => void flow.fitView({ maxZoom: 1, padding: 0.2 })}
      >
        <ScanIcon aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Minimap"
        aria-pressed={minimap}
        title="Minimap"
        onClick={onMinimap}
      >
        <MapIcon aria-hidden="true" />
      </Button>
    </Panel>
  )
}

/**
 * The selected card's width as a number field: the way to resize without
 * dragging (spec 6.10). Enter or leaving the field saves it, within
 * 200–480; Escape puts the card's width back.
 */
function WidthField({
  width,
  onChange,
}: {
  width: number
  onChange(width: number): void
}) {
  const [draft, setDraft] = useState(String(Math.round(width)))
  // The width changed from outside (the handle, a reload): the field
  // follows, as React allows for a value derived from props.
  const [shown, setShown] = useState(width)
  if (width !== shown) {
    setShown(width)
    setDraft(String(Math.round(width)))
  }
  function commit() {
    const value = Number(draft)
    if (draft.trim() === "" || !Number.isFinite(value)) {
      setDraft(String(Math.round(width)))
      return
    }
    const next = Math.min(
      Math.max(Math.round(value), CARD_MIN_WIDTH),
      CARD_MAX_WIDTH
    )
    setDraft(String(next))
    if (next !== Math.round(width)) onChange(next)
  }
  return (
    <label className="flex items-center gap-1.5 text-muted-foreground">
      Width
      <Input
        type="number"
        inputMode="numeric"
        min={CARD_MIN_WIDTH}
        max={CARD_MAX_WIDTH}
        step={10}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit()
          if (event.key === "Escape") setDraft(String(Math.round(width)))
        }}
        className="h-7 w-20 tabular-nums"
      />
    </label>
  )
}

function Editor({
  canvasId,
  detail,
  taskId,
}: {
  canvasId: number
  detail: CanvasDetail
  taskId: string | undefined
}) {
  const page = canvasPage(canvasId)
  const flow = useReactFlow<TaskNode>()
  const navigate = useNavigate()
  const { search } = useLocation()
  const { theme } = useTheme()
  const tz = useSettings().data?.timezone ?? browserTimezone()
  const board = useBoardTasks()
  const projects = useProjectOptions()
  const [announcement, setAnnouncement] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [saver, saved] = useCanvasSaver(canvasId, (count) =>
    setAnnouncement(
      count === 1
        ? "A card could not be added: its task is gone or already on the canvas."
        : `${count} cards could not be added: their tasks are gone or already on the canvas.`
    )
  )
  const [panelOpen, setPanelOpen] = useState(true)
  const [minimap, setMinimap] = useState(true)
  const [measured, setMeasured] = useState<
    Record<string, { width: number; height: number }>
  >({})
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [live, setLive] = useState<Record<string, Live>>({})
  const paneRef = useRef<HTMLDivElement>(null)
  const [initialViewport] = useState(() => readViewport(canvasId))

  const tasksById = useTasksById(detail, board.data)
  const projectById = useMemo(
    () => new Map((projects.data ?? []).map((p) => [p.id, p])),
    [projects.data]
  )
  const cards = useMemo(
    () =>
      cardsOf(detail.items, saved.overlay).filter((c) =>
        tasksById.has(c.taskId)
      ),
    [detail.items, saved.overlay, tasksById]
  )
  const cardById = useMemo(
    () => new Map(cards.map((c) => [c.clientId, c])),
    [cards]
  )
  const onCanvas = useMemo(() => new Set(cards.map((c) => c.taskId)), [cards])

  const open = useCallback(
    (id: number) =>
      void navigate(
        { pathname: taskDetailsPath(page, id), search },
        { state: openedFromPageState }
      ),
    [navigate, page, search]
  )
  const onStatusError = useCallback((task: Task, error: unknown) => {
    setProblem(`Could not change “${task.title}”: ${describeError(error)}`)
  }, [])

  // Each card's data, made again only when its task, the projects or the
  // timezone change: while a card is dragged, the nodes are rebuilt on every
  // pointer move, and the same data lets memo(TaskCardNode) skip the cards
  // that did not move (up to 2000 of them).
  const dataByTask = useMemo(() => {
    const byTask = new Map<number, TaskNode["data"]>()
    for (const task of tasksById.values()) {
      const project: Project | undefined =
        task.project_id != null ? projectById.get(task.project_id) : undefined
      byTask.set(task.id, { task, project, tz, onOpen: open, onStatusError })
    }
    return byTask
  }, [tasksById, projectById, tz, open, onStatusError])

  const nodes = useMemo<TaskNode[]>(
    () =>
      cards.flatMap((card) => {
        const data = dataByTask.get(card.taskId)
        if (!data) return []
        const now = live[card.clientId]
        return [
          {
            id: card.clientId,
            type: "task" as const,
            position: { x: now?.x ?? card.x, y: now?.y ?? card.y },
            width: now?.width ?? card.width,
            measured: measured[card.clientId],
            selected: selected.has(card.clientId),
            zIndex: card.z,
            ariaRole: "group",
            ariaLabel: data.task.title,
            data,
          },
        ]
      }),
    [cards, dataByTask, live, measured, selected]
  )

  function onNodesChange(changes: NodeChange<TaskNode>[]) {
    const moved: { clientId: string; fields: Partial<Geometry> }[] = []
    const removed: string[] = []
    const nextLive: Record<string, Live | null> = {}
    const nextMeasured: Record<string, { width: number; height: number }> = {}
    const nextSelected: Record<string, boolean> = {}
    for (const change of changes) {
      switch (change.type) {
        case "position":
          if (!change.position) break
          if (change.dragging) {
            nextLive[change.id] = { ...change.position }
          } else {
            moved.push({ clientId: change.id, fields: { ...change.position } })
            nextLive[change.id] = null
          }
          break
        case "dimensions":
          if (!change.dimensions) break
          if (change.resizing !== undefined || change.setAttributes) {
            const width = Math.round(change.dimensions.width)
            if (change.resizing) {
              nextLive[change.id] = { width }
            } else {
              const height = Math.max(
                72,
                Math.round(measured[change.id]?.height ?? CARD_HEIGHT)
              )
              moved.push({ clientId: change.id, fields: { width, height } })
              nextLive[change.id] = null
            }
          } else {
            nextMeasured[change.id] = change.dimensions
          }
          break
        case "select":
          nextSelected[change.id] = change.selected
          break
        case "remove":
          removed.push(change.id)
          break
      }
    }
    if (Object.keys(nextMeasured).length > 0) {
      setMeasured((m) => ({ ...m, ...nextMeasured }))
    }
    if (Object.keys(nextSelected).length > 0) {
      setSelected((s) => {
        const next = new Set(s)
        for (const [id, on] of Object.entries(nextSelected)) {
          if (on) next.add(id)
          else next.delete(id)
        }
        return next
      })
    }
    if (moved.length > 0) saver.change((o) => changeCards(o, moved))
    if (Object.keys(nextLive).length > 0) {
      setLive((l) => {
        const next = { ...l }
        for (const [id, value] of Object.entries(nextLive)) {
          if (value) next[id] = { ...next[id], ...value }
          else delete next[id]
        }
        return next
      })
    }
    if (removed.length > 0) removeFromCanvas(removed)
  }

  function removeFromCanvas(ids: string[]) {
    if (ids.length === 0) return
    saver.change((o) => removeCards(o, ids))
    setSelected((s) => new Set([...s].filter((id) => !ids.includes(id))))
    setAnnouncement(
      ids.length === 1
        ? `Removed “${tasksById.get(cardById.get(ids[0])?.taskId ?? -1)?.title ?? "card"}” from the canvas. The task stays in Tasks.`
        : `Removed ${ids.length} cards from the canvas. The tasks stay in Tasks.`
    )
  }

  /** Puts a task's card with its middle at a point of the canvas. */
  function addAt(task: Task, point: { x: number; y: number }) {
    if (onCanvas.has(task.id)) return
    // Measured heights where known: a card's height follows its title.
    const rects = cards.map((c) => ({
      ...c,
      height: measured[c.clientId]?.height ?? c.height,
    }))
    const spot = freeSpot(rects, point, {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
    })
    const z = cards.reduce((top, c) => Math.max(top, c.z), 0) + 1
    saver.change((o) =>
      addCard(o, {
        clientId: crypto.randomUUID(),
        taskId: task.id,
        ...spot,
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        z,
      })
    )
    setAnnouncement(`Added “${task.title}” to the canvas.`)
  }

  function middleOfView() {
    const rect = paneRef.current?.getBoundingClientRect()
    return flow.screenToFlowPosition(
      rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : { x: 0, y: 0 }
    )
  }

  function onDragOver(event: DragEvent) {
    if (!event.dataTransfer.types.includes(TASK_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }

  function onDrop(event: DragEvent) {
    const id = Number(event.dataTransfer.getData(TASK_DRAG_TYPE))
    const task = board.data?.find((t) => t.id === id)
    if (!task) return
    event.preventDefault()
    addAt(
      task,
      flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    )
  }

  const selectedCards = cards.filter((c) => selected.has(c.clientId))

  /**
   * Keys with focus on the canvas: Enter opens the focused card, Delete and
   * Backspace take the selected ones off; Shift+1, Shift+0 and Ctrl+0
   * (spec 6.1).
   */
  function onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement
    if (target.closest("input, textarea, select, button")) return
    if (event.key === "Delete" || event.key === "Backspace") {
      if (taskId === undefined && selectedCards.length > 0) {
        event.preventDefault()
        removeFromCanvas(selectedCards.map((c) => c.clientId))
      }
      return
    }
    if (event.key === "Enter") {
      const node = target.closest<HTMLElement>(".react-flow__node")
      const card = node?.dataset.id ? cardById.get(node.dataset.id) : undefined
      if (card) {
        event.preventDefault()
        open(card.taskId)
      }
      return
    }
    if (event.shiftKey && (event.code === "Digit1" || event.key === "!")) {
      event.preventDefault()
      void flow.fitView({ maxZoom: 1, padding: 0.2 })
    } else if (
      (event.shiftKey && event.code === "Digit0") ||
      ((event.ctrlKey || event.metaKey) && event.key === "0")
    ) {
      event.preventDefault()
      void flow.zoomTo(1)
    }
  }

  // Leaving the canvas while changes are not saved asks first; opening and
  // closing a task's details on it does not (spec 6.9).
  const blocker = useSharedBlocker(
    ({ nextLocation }) =>
      (saved.status === "error" || saver.retrying) &&
      nextLocation.pathname !== page &&
      !nextLocation.pathname.startsWith(`${page}/`)
  )

  useEffect(() => {
    if (saved.status === "saved") return
    const warn = (event: BeforeUnloadEvent) => {
      if (saver.unsaved) event.preventDefault()
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [saved.status, saver])

  return (
    <main className="flex h-[calc(100svh-3.5rem)] min-h-96 flex-col">
      <PageTitle title={detail.canvas.name} />
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <BackLink />
        <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight">
          {detail.canvas.name}
        </h1>
        <SaveIndicator state={saved} onRetry={() => saver.retry()} />
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          aria-pressed={panelOpen}
          onClick={() => setPanelOpen((v) => !v)}
        >
          {panelOpen ? (
            <PanelLeftCloseIcon data-icon="inline-start" aria-hidden="true" />
          ) : (
            <PanelLeftOpenIcon data-icon="inline-start" aria-hidden="true" />
          )}
          Tasks panel
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        {panelOpen && (
          <TasksPanel
            tasks={board.data}
            failed={board.isError}
            onCanvas={onCanvas}
            projects={projects.data}
            onAdd={(task) => addAt(task, middleOfView())}
          />
        )}
        <div
          ref={paneRef}
          className="canvas-editor relative min-w-0 flex-1"
          onDragOver={onDragOver}
          onDrop={onDrop}
          onKeyDown={onKeyDown}
        >
          <ReactFlow<TaskNode>
            nodes={nodes}
            onNodesChange={onNodesChange}
            nodeTypes={nodeTypes}
            onNodeDoubleClick={(_, node) => open(node.data.task.id)}
            onMoveEnd={(_, viewport: Viewport) =>
              storeViewport(canvasId, viewport)
            }
            defaultViewport={initialViewport ?? undefined}
            fitView={initialViewport === null && cards.length > 0}
            fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
            onlyRenderVisibleElements
            colorMode={theme}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            panOnScroll
            selectionOnDrag
            panOnDrag={[1]}
            selectionKeyCode={null}
            multiSelectionKeyCode="Shift"
            // React Flow would listen on the whole page: a key pressed in the
            // task's details or the panel would take cards off behind them.
            // onKeyDown on the pane handles Delete and Backspace instead.
            deleteKeyCode={null}
            zoomOnDoubleClick={false}
            aria-label="Canvas"
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
            <ZoomControls
              minimap={minimap}
              onMinimap={() => setMinimap((v) => !v)}
            />
            {minimap && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                className="!mb-16"
                ariaLabel="Minimap"
              />
            )}
            {selectedCards.length > 0 && (
              <Panel
                position="top-center"
                className="flex items-center gap-2 rounded-lg border bg-card p-1 pl-3 text-sm shadow-xs"
              >
                <span className="text-muted-foreground">
                  {selectedCards.length === 1
                    ? "1 card selected"
                    : `${selectedCards.length} cards selected`}
                </span>
                {selectedCards.length === 1 && (
                  <WidthField
                    key={selectedCards[0].clientId}
                    width={selectedCards[0].width}
                    onChange={(width) =>
                      saver.change((o) =>
                        changeCards(o, [
                          {
                            clientId: selectedCards[0].clientId,
                            fields: { width },
                          },
                        ])
                      )
                    }
                  />
                )}
                {selectedCards.length === 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => open(selectedCards[0].taskId)}
                  >
                    Open details
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    removeFromCanvas(selectedCards.map((c) => c.clientId))
                  }
                >
                  Remove from canvas
                </Button>
              </Panel>
            )}
          </ReactFlow>
          {cards.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
              <p className="max-w-xs rounded-lg border bg-card/90 p-4 text-center text-sm text-muted-foreground shadow-xs">
                This canvas is empty. Drag a task from the panel, or press +
                next to it to put it in the middle of the view.
              </p>
            </div>
          )}
          {problem && (
            <div
              role="alert"
              className="absolute top-3 left-3 z-10 flex max-w-md items-start gap-2 rounded-lg border border-destructive/40 bg-card p-3 text-sm text-destructive shadow-sm"
            >
              <span className="flex-1">{problem}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Dismiss"
                onClick={() => setProblem(null)}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
      </div>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <TaskDetailsSheet
        taskId={taskId}
        tz={tz}
        projects={projects.data}
        page={page}
      />
      <AlertDialog
        open={blocker.state === "blocked"}
        onOpenChange={(next) => {
          if (!next && blocker.state === "blocked") blocker.reset()
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>
              Some changes on this canvas are not saved yet. If you leave now,
              they are lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => blocker.state === "blocked" && blocker.proceed()}
            >
              Leave
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
