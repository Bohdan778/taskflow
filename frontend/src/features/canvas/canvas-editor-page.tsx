/**
 * /canvas/:canvasId (and /canvas/:canvasId/tasks/:taskId with a task's
 * details open over it): the canvas editor with task cards (stage A3 of
 * docs/canvas/plan.md, #217) and sections (B1, #218).
 *
 * The items are itemsOf(the canvas's items, the unsaved overlay); React
 * Flow gets them as controlled nodes, sections first and below the cards.
 * While an item is dragged or resized the editor keeps its live place here,
 * and hands the end result to the CanvasSaver, which saves in batches (spec
 * 6.9). Every item keeps canvas coordinates: a dragged section moves the
 * items in it by the same amount, here, in the same batch (sections.ts).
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
  FolderInputIcon,
  CloudCheckIcon,
  LoaderCircleIcon,
  MapIcon,
  MinusIcon,
  MousePointer2Icon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  ScanIcon,
  ShapesIcon,
  SquareDashedIcon,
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
  type PointerEvent,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { useSettings } from "@/features/calendar/api"
import { useCanvas, type CanvasDetail } from "@/features/canvas/api"
import { freeSpot } from "@/features/canvas/placement"
import { CanvasSaver, type SaverState } from "@/features/canvas/saver"
import {
  dropTarget,
  descendants,
  frameFor,
  hiddenItems,
  placeIn,
  SECTION_HEADER,
  sectionTargets,
  shownRect,
  type Rect,
} from "@/features/canvas/sections"
import {
  SectionCardNode,
  type SectionNode,
} from "@/features/canvas/section-node"
import {
  addCard,
  addSection,
  CARD_HEIGHT,
  CARD_MAX_WIDTH,
  CARD_MIN_WIDTH,
  CARD_WIDTH,
  changeItems,
  itemsOf,
  removeItems,
  SECTION_HEIGHT,
  SECTION_MIN_HEIGHT,
  SECTION_MIN_WIDTH,
  SECTION_NAME,
  SECTION_WIDTH,
  type Card,
  type Fields,
  type Geometry,
  type Item,
  type Section,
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

const nodeTypes: NodeTypes = { task: TaskCardNode, section: SectionCardNode }

type CanvasNode = TaskNode | SectionNode

type Tool = "select" | "section"

/** React Flow layers: sections under the cards, a section in one above it. */
const SECTION_LAYER = -30000
const INNER_SECTION_LAYER = -20000

/** Items whose section is not among them: those that move on their own. */
function topmost(items: readonly Item[], byId: ReadonlyMap<string, Item>) {
  const ids = new Set(items.map((i) => i.clientId))
  return items.filter((item) => {
    for (let p = item.parent; p !== null; p = byId.get(p)?.parent ?? null) {
      if (ids.has(p)) return false
    }
    return true
  })
}

const isSection = (item: Item | undefined): item is Section =>
  item?.kind === "section"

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

type Live = Partial<Pick<Geometry, "x" | "y" | "width" | "height">>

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

/** The left tool bar (spec 5.1): Select (V) and Section (F) for now. */
function ToolBar({ tool, onTool }: { tool: Tool; onTool(tool: Tool): void }) {
  const tools = [
    { id: "select", label: "Select", key: "V", Icon: MousePointer2Icon },
    { id: "section", label: "Section", key: "F", Icon: SquareDashedIcon },
  ] as const
  return (
    <Panel
      position="center-left"
      className="!m-3 flex flex-col gap-1 rounded-lg border bg-card p-1 shadow-xs"
      aria-label="Tools"
      role="toolbar"
      aria-orientation="vertical"
    >
      {tools.map(({ id, label, key, Icon }) => (
        <Button
          key={id}
          variant={tool === id ? "secondary" : "ghost"}
          size="icon-sm"
          aria-label={label}
          aria-keyshortcuts={key}
          aria-pressed={tool === id}
          title={`${label} (${key})`}
          onClick={() => onTool(id)}
        >
          <Icon aria-hidden="true" />
        </Button>
      ))}
    </Panel>
  )
}

/**
 * Over the canvas while the Section tool is on: a drag draws a section's
 * frame, a click puts one of the usual size there. In screen pixels of the
 * pane; the editor turns the frame into canvas coordinates.
 */
function SectionDrawer({
  onDraw,
}: {
  onDraw(from: { x: number; y: number }, to: { x: number; y: number }): void
}) {
  const [start, setStart] = useState<{ x: number; y: number } | null>(null)
  const [end, setEnd] = useState<{ x: number; y: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const local = (event: PointerEvent) => {
    const rect = box.current!.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }
  const client = (point: { x: number; y: number }) => {
    const rect = box.current!.getBoundingClientRect()
    return { x: point.x + rect.left, y: point.y + rect.top }
  }
  return (
    <div
      ref={box}
      className="absolute inset-0 z-[5] cursor-crosshair touch-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setStart(local(event))
        setEnd(local(event))
      }}
      onPointerMove={(event) => start && setEnd(local(event))}
      onPointerUp={(event) => {
        if (!start) return
        const last = local(event)
        setStart(null)
        setEnd(null)
        onDraw(client(start), client(last))
      }}
    >
      <p className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-lg border bg-card px-3 py-1.5 text-sm text-muted-foreground shadow-xs">
        Drag to draw a section, or click to place one. Esc to stop.
      </p>
      {start && end && (
        <div
          aria-hidden="true"
          className="absolute rounded-xl border-2 border-dashed border-primary bg-primary/10"
          style={{
            left: Math.min(start.x, end.x),
            top: Math.min(start.y, end.y),
            width: Math.abs(end.x - start.x),
            height: Math.abs(end.y - start.y),
          }}
        />
      )}
    </div>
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
  const flow = useReactFlow<CanvasNode>()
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
  const [tool, setTool] = useState<Tool>("select")
  /** The section whose name is being edited. */
  const [renaming, setRenaming] = useState<string | null>(null)
  /** The section a dragged item would land in. */
  const [target, setTarget] = useState<string | null>(null)
  /** Items waiting for "Remove section only / and its contents". */
  const [removing, setRemoving] = useState<string[] | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const [initialViewport] = useState(() => readViewport(canvasId))

  const tasksById = useTasksById(detail, board.data)
  const projectById = useMemo(
    () => new Map((projects.data ?? []).map((p) => [p.id, p])),
    [projects.data]
  )
  const items = useMemo(
    () =>
      itemsOf(detail.items, saved.overlay).filter(
        (i) => i.kind !== "task" || tasksById.has(i.taskId)
      ),
    [detail.items, saved.overlay, tasksById]
  )
  const cards = useMemo(
    () => items.filter((i): i is Card => i.kind === "task"),
    [items]
  )
  const sections = useMemo(() => items.filter(isSection), [items])
  const itemById = useMemo(
    () => new Map(items.map((i) => [i.clientId, i])),
    [items]
  )
  const hidden = useMemo(() => hiddenItems(items), [items])
  // The items as they lie: a card is as high as its title makes it.
  const laid = useMemo(
    () =>
      items.map((i) =>
        i.kind === "task" && measured[i.clientId]
          ? { ...i, height: measured[i.clientId].height }
          : i
      ),
    [items, measured]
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

  /** Deselects items, e.g. those a collapsed section hides. */
  const deselect = useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return
    setSelected((s) => new Set([...s].filter((id) => !ids.includes(id))))
  }, [])

  const toggleSection = useCallback(
    (clientId: string) => {
      const section = itemById.get(clientId)
      if (!isSection(section)) return
      const collapsed = !section.data.collapsed
      saver.change((o) =>
        changeItems(o, [
          { clientId, fields: { data: { ...section.data, collapsed } } },
        ])
      )
      if (collapsed) deselect(descendants(items, clientId))
      setAnnouncement(
        `${collapsed ? "Collapsed" : "Expanded"} the section “${section.data.name}”.`
      )
    },
    [itemById, items, saver, deselect]
  )

  const renameSection = useCallback(
    (clientId: string, name: string | null) => {
      setRenaming(null)
      const section = itemById.get(clientId)
      if (!isSection(section) || name === null) return
      saver.change((o) =>
        changeItems(o, [
          { clientId, fields: { data: { ...section.data, name } } },
        ])
      )
      setAnnouncement(`Renamed the section to “${name}”.`)
    },
    [itemById, saver]
  )

  const nodes = useMemo<CanvasNode[]>(() => {
    const placed = (item: Item) => {
      const now = live[item.clientId]
      return {
        id: item.clientId,
        position: { x: now?.x ?? item.x, y: now?.y ?? item.y },
        measured: measured[item.clientId],
        selected: selected.has(item.clientId),
        hidden: hidden.has(item.clientId),
        ariaRole: "group" as const,
      }
    }
    // A section is drawn before what it holds, the outer ones first.
    const sectionNodes = sections
      .toSorted((a, b) => Number(a.parent !== null) - Number(b.parent !== null))
      .map((section): SectionNode => ({
        ...placed(section),
        type: "section",
        width: live[section.clientId]?.width ?? section.width,
        height: section.data.collapsed
          ? SECTION_HEADER
          : (live[section.clientId]?.height ?? section.height),
        zIndex: section.parent === null ? SECTION_LAYER : INNER_SECTION_LAYER,
        ariaLabel: `Section: ${section.data.name}`,
        data: {
          name: section.data.name,
          collapsed: section.data.collapsed,
          count: descendants(items, section.clientId).length,
          target: target === section.clientId,
          editing: renaming === section.clientId,
          onEdit: setRenaming,
          onRename: renameSection,
          onToggle: toggleSection,
        },
      }))
    const cardNodes = cards.flatMap((card): TaskNode[] => {
      const data = dataByTask.get(card.taskId)
      if (!data) return []
      return [
        {
          ...placed(card),
          type: "task",
          width: live[card.clientId]?.width ?? card.width,
          zIndex: card.z,
          ariaLabel: data.task.title,
          data,
        },
      ]
    })
    return [...sectionNodes, ...cardNodes]
  }, [
    items,
    sections,
    cards,
    dataByTask,
    live,
    measured,
    selected,
    hidden,
    target,
    renaming,
    renameSection,
    toggleSection,
  ])

  /** An item's rectangle at a new place, as it lies on screen. */
  const rectAt = (item: Item, at: { x: number; y: number }): Rect => ({
    ...shownRect(laid.find((i) => i.clientId === item.clientId) ?? item),
    ...at,
  })

  /**
   * The new places of dragged items, with the items in each dragged
   * section moved by as much (unless dragged themselves).
   */
  function followers(positions: Map<string, { x: number; y: number }>) {
    const places = new Map(positions)
    for (const [id, at] of positions) {
      const item = itemById.get(id)
      if (!isSection(item)) continue
      const dx = at.x - item.x
      const dy = at.y - item.y
      for (const inside of descendants(items, id)) {
        const it = itemById.get(inside)
        if (!it || positions.has(inside)) continue
        places.set(inside, { x: it.x + dx, y: it.y + dy })
      }
    }
    return places
  }

  /** Where each dragged item that moves on its own would land. */
  function landings(places: Map<string, { x: number; y: number }>) {
    const after = laid.map((i) => {
      const at = places.get(i.clientId)
      return at ? { ...i, ...at } : i
    })
    const roots = topmost(
      [...places.keys()].flatMap((id) => itemById.get(id) ?? []),
      itemById
    )
    return roots.map((root) => {
      const moved = after.find((i) => i.clientId === root.clientId)!
      return {
        item: root,
        section: dropTarget(after, moved, rectAt(root, moved)),
      }
    })
  }

  function onNodesChange(changes: NodeChange<CanvasNode>[]) {
    const moved = new Map<string, Fields>()
    const dragging = new Map<string, { x: number; y: number }>()
    const dropped = new Map<string, { x: number; y: number }>()
    const removed: string[] = []
    const nextLive: Record<string, Live | null> = {}
    const nextMeasured: Record<string, { width: number; height: number }> = {}
    const nextSelected: Record<string, boolean> = {}
    for (const change of changes) {
      switch (change.type) {
        case "position":
          if (!change.position) break
          if (change.dragging) dragging.set(change.id, { ...change.position })
          else dropped.set(change.id, { ...change.position })
          break
        case "dimensions": {
          if (!change.dimensions) break
          if (change.resizing === undefined && !change.setAttributes) {
            nextMeasured[change.id] = change.dimensions
            break
          }
          const item = itemById.get(change.id)
          const width = Math.round(change.dimensions.width)
          if (isSection(item)) {
            const size = {
              width: Math.max(SECTION_MIN_WIDTH, width),
              height: Math.max(
                SECTION_MIN_HEIGHT,
                Math.round(change.dimensions.height)
              ),
            }
            if (change.resizing) {
              nextLive[change.id] = size
            } else {
              moved.set(change.id, size)
              nextLive[change.id] = null
            }
          } else if (change.resizing) {
            nextLive[change.id] = { width }
          } else {
            const height = Math.max(
              72,
              Math.round(measured[change.id]?.height ?? CARD_HEIGHT)
            )
            moved.set(change.id, { width, height })
            nextLive[change.id] = null
          }
          break
        }
        case "select":
          nextSelected[change.id] = change.selected
          break
        case "remove":
          removed.push(change.id)
          break
      }
    }
    if (dragging.size > 0) {
      const places = followers(dragging)
      for (const [id, at] of places) nextLive[id] = at
      const landing = landings(places).find((l) => l.section !== l.item.parent)
      setTarget(landing?.section ?? null)
    }
    if (dropped.size > 0) {
      const places = followers(dropped)
      for (const [id, at] of places) {
        moved.set(id, { ...moved.get(id), ...at })
        nextLive[id] = null
      }
      for (const { item, section } of landings(places)) {
        if (section !== item.parent) {
          moved.set(item.clientId, {
            ...moved.get(item.clientId),
            parent: section,
          })
        }
      }
      setTarget(null)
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
    if (moved.size > 0) {
      const list = [...moved].map(([clientId, fields]) => ({
        clientId,
        fields,
      }))
      saver.change((o) => changeItems(o, list))
    }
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
    if (removed.length > 0) requestRemove(removed)
  }

  /**
   * Takes items off the canvas. A section that holds items not taken off
   * with it asks first: only the section, or the section and its contents.
   */
  function requestRemove(ids: string[]) {
    if (ids.length === 0) return
    const asks = ids.some(
      (id) =>
        isSection(itemById.get(id)) &&
        descendants(items, id).some((d) => !ids.includes(d))
    )
    if (asks) setRemoving(ids)
    else removeFromCanvas(ids, "contents")
  }

  /**
   * "contents": the sections go with all they hold. "only": what they held
   * goes to the section around them, if one stays, or lies in none.
   */
  function removeFromCanvas(ids: string[], mode: "only" | "contents") {
    const gone = new Set(ids)
    const changes: { clientId: string; fields: Fields }[] = []
    for (const id of ids) {
      if (!isSection(itemById.get(id))) continue
      if (mode === "contents") {
        for (const inside of descendants(items, id)) gone.add(inside)
        continue
      }
      let around = itemById.get(id)!.parent
      while (around !== null && gone.has(around)) {
        around = itemById.get(around)?.parent ?? null
      }
      for (const child of items) {
        if (child.parent === id && !gone.has(child.clientId)) {
          changes.push({ clientId: child.clientId, fields: { parent: around } })
        }
      }
    }
    const all = [...gone]
    saver.change((o) => removeItems(changeItems(o, changes), all))
    deselect(all)
    const list = all.flatMap((id) => itemById.get(id) ?? [])
    const named = list.filter(isSection)
    const kept = mode === "only" && changes.length > 0
    if (named.length === 0) {
      setAnnouncement(
        list.length === 1
          ? `Removed “${tasksById.get((list[0] as Card).taskId)?.title ?? "card"}” from the canvas. The task stays in Tasks.`
          : `Removed ${list.length} cards from the canvas. The tasks stay in Tasks.`
      )
    } else if (list.length === 1) {
      setAnnouncement(`Removed the section “${named[0].data.name}”.`)
    } else {
      setAnnouncement(
        kept
          ? `Removed ${list.length} items from the canvas; what the sections held stays. The tasks stay in Tasks.`
          : `Removed ${list.length} items from the canvas. The tasks stay in Tasks.`
      )
    }
  }

  /** Puts a task's card with its middle at a point of the canvas. */
  function addAt(task: Task, point: { x: number; y: number }) {
    if (onCanvas.has(task.id)) return
    // Measured heights where known: a card's height follows its title.
    const rects = laid.filter((i) => i.kind === "task")
    const size = { width: CARD_WIDTH, height: CARD_HEIGHT }
    const spot = freeSpot(rects, point, size)
    const z = cards.reduce((top, c) => Math.max(top, c.z), 0) + 1
    const clientId = crypto.randomUUID()
    const card: Card = {
      kind: "task",
      clientId,
      id: null,
      taskId: task.id,
      parent: null,
      ...spot,
      ...size,
      z,
    }
    const parent = dropTarget(laid, card, { ...spot, ...size })
    saver.change((o) => addCard(o, { ...card, parent }))
    const section = parent ? itemById.get(parent) : undefined
    setAnnouncement(
      isSection(section)
        ? `Added “${task.title}” to the canvas, in the section “${section.data.name}”.`
        : `Added “${task.title}” to the canvas.`
    )
  }

  /** A section over `frame` (canvas coordinates), taking in what it covers. */
  function drawSection(frame: Rect) {
    const rect = {
      x: Math.round(frame.x),
      y: Math.round(frame.y),
      width: Math.max(SECTION_MIN_WIDTH, Math.round(frame.width)),
      height: Math.max(SECTION_MIN_HEIGHT, Math.round(frame.height)),
    }
    setTool("select")
    const where = frameFor(laid, rect)
    if (!where.allowed) {
      setProblem(
        "A section can lie in a section, but not in one that lies in a section itself."
      )
      return
    }
    const clientId = crypto.randomUUID()
    saver.change((o) =>
      changeItems(
        addSection(o, {
          clientId,
          parent: where.parent,
          data: { name: SECTION_NAME, collapsed: false },
          ...rect,
          z: 0,
        }),
        where.takes.map((id) => ({
          clientId: id,
          fields: { parent: clientId },
        }))
      )
    )
    setSelected(new Set([clientId]))
    setRenaming(clientId)
    setAnnouncement(
      where.takes.length === 0
        ? "Added a section. Type its name."
        : `Added a section around ${where.takes.length === 1 ? "1 item" : `${where.takes.length} items`}. Type its name.`
    )
  }

  function onDraw(
    from: { x: number; y: number },
    to: { x: number; y: number }
  ) {
    const a = flow.screenToFlowPosition(from)
    const b = flow.screenToFlowPosition(to)
    const small = Math.abs(to.x - from.x) < 8 && Math.abs(to.y - from.y) < 8
    drawSection(
      small
        ? { x: a.x, y: a.y, width: SECTION_WIDTH, height: SECTION_HEIGHT }
        : {
            x: Math.min(a.x, b.x),
            y: Math.min(a.y, b.y),
            width: Math.abs(b.x - a.x),
            height: Math.abs(b.y - a.y),
          }
    )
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

  const selectedItems = items.filter(
    (i) => selected.has(i.clientId) && !hidden.has(i.clientId)
  )
  const selectedCards = selectedItems.filter(
    (i): i is Card => i.kind === "task"
  )
  const moving = topmost(selectedItems, itemById)
  const targets = sectionTargets(laid, moving)

  /**
   * "Move to section…" (spec 6.10): each item, with what it holds, to a
   * free place inside the section, which grows if needed; or, for "No
   * section", out to the right of the section it was in.
   */
  function moveTo(sectionId: string | null) {
    let work: Item[] = laid
    const changes = new Map<string, Fields>()
    const set = (id: string, fields: Fields) => {
      changes.set(id, { ...changes.get(id), ...fields })
      work = work.map((i) =>
        i.clientId === id ? ({ ...i, ...fields } as Item) : i
      )
    }
    const find = (id: string) => work.find((i) => i.clientId === id)!
    const shift = (item: Item, to: { x: number; y: number }) => {
      const dx = to.x - item.x
      const dy = to.y - item.y
      for (const inside of descendants(work, item.clientId)) {
        const it = find(inside)
        set(inside, { x: it.x + dx, y: it.y + dy })
      }
    }
    const roots = moving.filter((i) => i.parent !== sectionId)
    for (const root of roots) {
      const item = find(root.clientId)
      const size = shownRect(item)
      if (sectionId !== null) {
        const section = find(sectionId) as Section
        const spot = placeIn(work, section, size, new Set([item.clientId]))
        shift(item, spot)
        set(item.clientId, { x: spot.x, y: spot.y, parent: sectionId })
        if (spot.grow) set(sectionId, spot.grow)
      } else {
        let outer = find(item.parent!)
        while (outer.parent !== null) outer = find(outer.parent)
        const others = work.filter(
          (i) => i.parent === null && i.clientId !== item.clientId
        )
        const spot = freeSpot(
          others.map(shownRect),
          {
            x: outer.x + outer.width + 24 + size.width / 2,
            y: item.y + size.height / 2,
          },
          size
        )
        shift(item, spot)
        set(item.clientId, { ...spot, parent: null })
      }
    }
    if (changes.size === 0) return
    saver.change((o) =>
      changeItems(
        o,
        [...changes].map(([clientId, fields]) => ({ clientId, fields }))
      )
    )
    const what =
      roots.length === 1
        ? `“${
            isSection(roots[0])
              ? roots[0].data.name
              : (tasksById.get(roots[0].taskId)?.title ?? "card")
          }”`
        : `${roots.length} items`
    const into = sectionId ? itemById.get(sectionId) : undefined
    setAnnouncement(
      isSection(into)
        ? `Moved ${what} to the section “${into.data.name}”.`
        : `Took ${what} out of the section.`
    )
  }

  /**
   * Keys with focus on the canvas: Enter opens the focused card or renames
   * the focused section, Delete and Backspace take the selected items off;
   * V and F pick a tool, Esc puts the Section tool away and Enter with it
   * puts a section in the middle of the view; Shift+1, Shift+0 and Ctrl+0
   * (spec 6.1).
   */
  function onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement
    if (target.closest("input, textarea, select, button")) return
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey
    if (event.key === "Escape" && tool === "section") {
      event.preventDefault()
      setTool("select")
      return
    }
    if (plain && (event.key === "v" || event.key === "V")) {
      setTool("select")
      return
    }
    if (plain && (event.key === "f" || event.key === "F")) {
      setTool("section")
      return
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      if (taskId === undefined && selectedItems.length > 0) {
        event.preventDefault()
        requestRemove(selectedItems.map((i) => i.clientId))
      }
      return
    }
    if (event.key === "Enter") {
      if (tool === "section") {
        event.preventDefault()
        const middle = middleOfView()
        drawSection({
          x: middle.x - SECTION_WIDTH / 2,
          y: middle.y - SECTION_HEIGHT / 2,
          width: SECTION_WIDTH,
          height: SECTION_HEIGHT,
        })
        return
      }
      const node = target.closest<HTMLElement>(".react-flow__node")
      const item = node?.dataset.id ? itemById.get(node.dataset.id) : undefined
      if (item?.kind === "task") {
        event.preventDefault()
        open(item.taskId)
      } else if (item) {
        event.preventDefault()
        setRenaming(item.clientId)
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

  const removingSections = (removing ?? []).flatMap((id) => {
    const item = itemById.get(id)
    return isSection(item) ? [item] : []
  })
  const onlyCards = selectedCards.length === selectedItems.length
  const anyInSection = moving.some((i) => i.parent !== null)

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
          className="canvas-editor relative min-w-0 flex-1 outline-none"
          // A click on the empty canvas focuses it (not the page), so the
          // canvas's keys (V, F, Shift+1…) work after it.
          tabIndex={-1}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onKeyDown={onKeyDown}
        >
          <ReactFlow<CanvasNode>
            nodes={nodes}
            onNodesChange={onNodesChange}
            nodeTypes={nodeTypes}
            onNodeDoubleClick={(_, node) =>
              node.type === "task"
                ? open(node.data.task.id)
                : setRenaming(node.id)
            }
            onMoveEnd={(_, viewport: Viewport) =>
              storeViewport(canvasId, viewport)
            }
            defaultViewport={initialViewport ?? undefined}
            fitView={initialViewport === null && items.length > 0}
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
            <ToolBar tool={tool} onTool={setTool} />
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
                nodeColor={(node) =>
                  node.type === "section"
                    ? "transparent"
                    : "var(--xy-minimap-node-background-color)"
                }
                nodeStrokeColor={(node) =>
                  node.type === "section" ? "var(--muted-foreground)" : "none"
                }
                nodeStrokeWidth={4}
              />
            )}
            {selectedItems.length > 0 && (
              <Panel
                position="top-center"
                className="flex items-center gap-2 rounded-lg border bg-card p-1 pl-3 text-sm shadow-xs"
              >
                <span className="whitespace-nowrap text-muted-foreground">
                  {onlyCards
                    ? selectedCards.length === 1
                      ? "1 card selected"
                      : `${selectedCards.length} cards selected`
                    : selectedItems.length === 1
                      ? "1 section selected"
                      : `${selectedItems.length} items selected`}
                </span>
                {onlyCards && selectedCards.length === 1 && (
                  <WidthField
                    key={selectedCards[0].clientId}
                    width={selectedCards[0].width}
                    onChange={(width) =>
                      saver.change((o) =>
                        changeItems(o, [
                          {
                            clientId: selectedCards[0].clientId,
                            fields: { width },
                          },
                        ])
                      )
                    }
                  />
                )}
                {onlyCards && selectedCards.length === 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => open(selectedCards[0].taskId)}
                  >
                    Open details
                  </Button>
                )}
                {(targets.length > 0 || anyInSection) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={<Button size="sm" variant="ghost" />}
                    >
                      <FolderInputIcon
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      Move to section…
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="max-h-72 min-w-48">
                      {targets.map((section) => (
                        <DropdownMenuItem
                          key={section.clientId}
                          disabled={moving.every(
                            (i) => i.parent === section.clientId
                          )}
                          onClick={() => moveTo(section.clientId)}
                        >
                          <span className="truncate">{section.data.name}</span>
                        </DropdownMenuItem>
                      ))}
                      {anyInSection && targets.length > 0 && (
                        <DropdownMenuSeparator />
                      )}
                      {anyInSection && (
                        <DropdownMenuItem onClick={() => moveTo(null)}>
                          No section
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    requestRemove(selectedItems.map((i) => i.clientId))
                  }
                >
                  Remove from canvas
                </Button>
              </Panel>
            )}
          </ReactFlow>
          {tool === "section" && <SectionDrawer onDraw={onDraw} />}
          {items.length === 0 && tool === "select" && (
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
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) setRemoving(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {removingSections.length === 1
                ? `Remove the section “${removingSections[0].data.name}”?`
                : `Remove ${removingSections.length} sections?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              What a section holds can stay on the canvas, or go with it. The
              tasks stay in Tasks either way.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="outline"
              onClick={() => {
                if (removing) removeFromCanvas(removing, "only")
                setRemoving(null)
              }}
            >
              Remove section only
            </AlertDialogAction>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (removing) removeFromCanvas(removing, "contents")
                setRemoving(null)
              }}
            >
              Remove section and its contents
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
