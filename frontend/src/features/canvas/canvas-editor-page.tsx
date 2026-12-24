/**
 * /canvas/:canvasId (and /canvas/:canvasId/tasks/:taskId with a task's
 * details open over it): the canvas editor with task cards (stage A3 of
 * docs/canvas/plan.md, #217), sections (B1, #218) and project sections
 * (B2, #219), Quick Create (B3, #220) and connectors (B4, #221).
 *
 * The items are itemsOf(the canvas's items, the unsaved overlay); React
 * Flow gets them as controlled nodes, sections first and below the cards.
 * While an item is dragged or resized the editor keeps its live place here,
 * and hands the end result to the CanvasSaver, which saves in batches (spec
 * 6.9). Every item keeps canvas coordinates: a dragged section moves the
 * items in it by the same amount, here, in the same batch (sections.ts).
 *
 * A card that lands in an active project's section from somewhere else
 * moves its task to that project (PATCH /tasks/{id}); the notice under the
 * canvas offers Undo, which puts the task back in its previous project and
 * the card back where it was. A failed move puts the card back at once.
 * Nothing else on the canvas changes a task's project (project-sections.ts).
 *
 * Quick Create (spec 6.4): the Task tool (K) or a double click on the empty
 * canvas opens a title field there; Enter creates the task (POST /tasks), in
 * the project of the project section under it if any, and then its card;
 * the notice's Undo deletes that task again (spec 6.8).
 *
 * Connectors (spec 6.7): lines between two items, drawn as React Flow
 * edges between the items' handles, so they follow the items. A line is
 * made by dragging from a selected item's handle, with the Connector tool
 * (C) by dragging from one item to another, or with "Connect to…" in the
 * item's bar (spec 6.10); a selected line gets its own bar for its arrows,
 * style, color and label. A line goes with either of its items (the server
 * takes it with them; here it is no longer drawn).
 *
 * Notes and text (C1, #222, spec 6.6): the Note (N) and Text (T) tools put
 * one where the user clicks and open it for typing; a double click, Enter
 * or "Edit" edits it again. Each is as big as its words: React Flow
 * measures it, the editor lays it out by that size and saves the size after
 * an edit (never on load). A text left empty goes. "Convert to task" makes a
 * task of a note (spec 6.4): the card takes the note's place, section and
 * lines.
 *
 * Shapes (C2, #223, spec 6.6): the Shape tool (S) draws a rectangle, a
 * rounded rectangle, an ellipse or a diamond (the kind picked over the
 * canvas while the tool is on) by a drag, or puts one by a click or Enter.
 * A shape is as big as the user makes it: its corner handle resizes it, and
 * its text (double click, Enter or "Edit") is cut off at its edge.
 *
 * Pencil and eraser (C3, #224, spec 6.6 and 10): the Pen tool (P) is a
 * layer over the canvas that collects the pointer's moves; on release the
 * stroke is simplified (drawings.ts) and becomes a drawing item, in the
 * section under its middle. The pen stays on, with the thickness and color
 * picked over the canvas. The Eraser (E) removes every stroke it touches,
 * whole, once the press ends; it never takes other items.
 *
 * Phones and narrow screens (D2, #227, spec 6.11, layout.ts): from 768 to
 * 1023 px the Tasks panel and the Outline lie over the canvas; narrower
 * than 768 px the canvas is a view without editing (viewOnly): it pans,
 * zooms, opens a card's task and marks it done, and nothing else changes
 * it.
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
  ConnectionMode,
  useReactFlow,
  useStore,
  ViewportPortal,
  type AriaLabelConfig,
  type EdgeChange,
  type EdgeTypes,
  type NodeChange,
  type NodeTypes,
  type OnConnectEnd,
  type Viewport,
} from "@xyflow/react"
import { cn } from "cn"
import {
  ArrowLeftIcon,
  BoldIcon,
  BringToFrontIcon,
  CopyIcon,
  CopyPlusIcon,
  EllipsisIcon,
  Redo2Icon,
  SendToBackIcon,
  Undo2Icon,
  CloudAlertIcon,
  FolderIcon,
  FolderInputIcon,
  ListTreeIcon,
  CloudCheckIcon,
  EraserIcon,
  ListPlusIcon,
  LoaderCircleIcon,
  MapIcon,
  MinusIcon,
  MonitorIcon,
  MousePointer2Icon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PencilIcon,
  PencilLineIcon,
  PlusIcon,
  ScanIcon,
  ShapesIcon,
  SplineIcon,
  SquareDashedIcon,
  SquareIcon,
  SquarePlusIcon,
  StickyNoteIcon,
  TypeIcon,
  XIcon,
} from "lucide-react"
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  startTransition,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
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
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useSettings } from "@/features/calendar/api"
import { useCanvas, type CanvasDetail } from "@/features/canvas/api"
import {
  CanvasOutline,
  type OutlineName,
} from "@/features/canvas/canvas-outline"
import {
  clipText,
  CLIP_MAX_BYTES,
  copyOf,
  ITEMS_MAX,
  LINES_MAX,
  parseClip,
  PASTE_STEP,
  pasteOf,
  pastePlace,
  type Clip,
} from "@/features/canvas/clipboard"
import {
  ConnectorEdgeView,
  type ConnectorEdge,
} from "@/features/canvas/connector-edge"
import {
  addConnector,
  attachedTo,
  changeConnector,
  CONNECTOR_COLORS,
  connectorsOf,
  connectorSides,
  itemUnder,
  LABEL_MAX,
  removeConnectors,
  restoreConnectors,
  type Arrows,
  type Connector,
  type ConnectorData,
  type Side,
} from "@/features/canvas/connectors"
import {
  convertedLines,
  DEFAULT_NOTE,
  DEFAULT_TEXT,
  firstLine,
  NOTE_COLORS,
  NOTE_MAX_WIDTH,
  NOTE_MIN_HEIGHT,
  NOTE_MIN_WIDTH,
  noteToTask,
  TEXT_COLORS,
  TEXT_MIN_HEIGHT,
  TEXT_MIN_WIDTH,
  TEXT_SIZES,
  type NoteColor,
  type TextColor,
  type TextSize,
} from "@/features/canvas/notes"
import {
  NoteCardNode,
  TextCardNode,
  type NoteNode,
  type TextNode,
} from "@/features/canvas/note-node"
import { flatOrder, outlineOf, stepIn } from "@/features/canvas/outline"
import { freeSpot } from "@/features/canvas/placement"
import {
  CanvasHistory,
  itemsAfter,
  planOf,
  type Drawn,
  type HistoryState,
  type Step,
} from "@/features/canvas/history"
import {
  onViewStart,
  useCanvasLayout,
  viewingKey,
} from "@/features/canvas/layout"
import {
  DrawingCardNode,
  type DrawingNode,
} from "@/features/canvas/drawing-node"
import { FarLayer } from "@/features/canvas/far-layer"
import { FarMiniMap } from "@/features/canvas/far-minimap"
import type { FarLine, FarLooks } from "@/features/canvas/far-view"
import {
  DEFAULT_DRAWING,
  DRAWING_COLORS,
  DRAWING_SIZES,
  sizeName,
  strokeHit,
  strokePath,
  strokeWidth,
  toStroke,
  type DrawingColor,
  type DrawingSize,
  type Point,
} from "@/features/canvas/drawings"
import { ShapeCardNode, type ShapeNode } from "@/features/canvas/shape-node"
import {
  aShape,
  DEFAULT_SHAPE,
  drawnFrame,
  SHAPE_BORDERS,
  SHAPE_FILLS,
  SHAPE_HEIGHT,
  SHAPE_KINDS,
  SHAPE_MAX_SIZE,
  SHAPE_MIN_SIZE,
  SHAPE_WIDTH,
  shapeName,
  shapeTitle,
  type ShapeBorder,
  type ShapeFill,
  type ShapeKind,
} from "@/features/canvas/shapes"
import { quickPlace, quickPlaceAfter } from "@/features/canvas/quick-create"
import { QuickCreateField } from "@/features/canvas/quick-create-field"
import {
  asShown,
  gridIn,
  openTasksOf,
  otherProjectSection,
  projectMoves,
  sectionProject,
  type ProjectMove,
} from "@/features/canvas/project-sections"
import {
  CanvasSaver,
  type Edited,
  type SaverState,
} from "@/features/canvas/saver"
import {
  dropTarget,
  descendants,
  frameFor,
  hiddenItems,
  landings,
  placeIn,
  SECTION_HEADER,
  sectionTargets,
  shownRect,
  topmost,
  withContents,
  type Rect,
} from "@/features/canvas/sections"
import {
  SectionCardNode,
  type SectionNode,
} from "@/features/canvas/section-node"
import {
  addCard,
  addElement,
  addSection,
  CARD_HEIGHT,
  CARD_MAX_WIDTH,
  CARD_MIN_WIDTH,
  CARD_WIDTH,
  changeItems,
  itemsOf,
  removeItems,
  resizedTo,
  restoreItems,
  SECTION_HEIGHT,
  SECTION_MIN_HEIGHT,
  SECTION_MIN_WIDTH,
  SECTION_NAME,
  SECTION_WIDTH,
  type Card,
  type Drawing,
  type Fields,
  type Geometry,
  type Item,
  type Note,
  type Section,
  type Shape,
  type Text,
} from "@/features/canvas/sync"
import {
  PROJECT_DRAG_TYPE,
  TASK_DRAG_TYPE,
  TasksPanel,
} from "@/features/canvas/tasks-panel"
import { TaskCardNode, type TaskNode } from "@/features/canvas/task-node"
import {
  frameOf,
  SNAP_DISTANCE,
  snapTo,
  type Guide,
} from "@/features/canvas/snap"
import { keepSame } from "@/features/canvas/stable"
import {
  culls,
  detailAt,
  dotGap,
  FAR_END_DELAY,
  FAR_LAYER_ITEMS,
  farWhileMoving,
  onlyVisibleAt,
} from "@/features/canvas/zoom-detail"
import {
  MAX_ZOOM,
  MIN_ZOOM,
  motionDuration,
  readViewport,
  storeViewport,
} from "@/features/canvas/viewport"
import { panWithLeft, useSpaceHeld } from "@/features/canvas/space-pan"
import { useViewGestures } from "@/features/canvas/view-gestures"
import {
  useBoardTasks,
  useChangeTaskProject,
  projectOptionsKey,
  useCreateTask,
  useDeleteTask,
  useProjectOptions,
  type Project,
} from "@/features/tasks/api"
import { DEFAULT_PRIORITY, type Task } from "@/features/tasks/board"
import { STATUS_LABELS } from "@/features/tasks/task-form"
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

const nodeTypes: NodeTypes = {
  task: TaskCardNode,
  section: SectionCardNode,
  note: NoteCardNode,
  text: TextCardNode,
  shape: ShapeCardNode,
  drawing: DrawingCardNode,
}
const edgeTypes: EdgeTypes = { connector: ConnectorEdgeView }

type CanvasNode =
  TaskNode | SectionNode | NoteNode | TextNode | ShapeNode | DrawingNode

type Tool =
  | "select"
  | "task"
  | "note"
  | "text"
  | "shape"
  | "section"
  | "pen"
  | "eraser"
  | "connector"

/** React Flow layers: sections under the cards, a section in one above it. */
const SECTION_LAYER = -30000
const INNER_SECTION_LAYER = -20000

/** The largest side a section may have, as the API checks it. */
const SECTION_MAX_SIZE = 1_000_000

/** How far one arrow key pans the view, in screen pixels (spec 6.10). */
const PAN_STEP = 50

/** The elements React Flow draws an item or a line in. */
const GRAPH = ".react-flow__node, .react-flow__edge"

/** What Tab stops at, as the browser has it. */
const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ")

/**
 * The page's Tab stops in document order, without what is hidden, inert
 * or not drawn (CSS display or visibility, where the browser can tell).
 */
function tabbables(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) =>
      !el.closest("[hidden], [inert], [aria-hidden='true']") &&
      (typeof el.checkVisibility !== "function" ||
        el.checkVisibility({ visibilityProperty: true }))
  )
}

/** The element of an item or a line, if React Flow has drawn it. */
function graphElement(
  pane: HTMLElement | null,
  clientId: string
): HTMLElement | null {
  return (
    pane?.querySelector<HTMLElement>(
      `.react-flow__node[data-id="${clientId}"], .react-flow__edge[data-id="${clientId}"]`
    ) ?? null
  )
}

/** Where Tab stops on an item: the item, then its own controls (a card's Done). */
function stopsIn(element: HTMLElement): HTMLElement[] {
  return [
    element,
    ...[...element.querySelectorAll<HTMLElement>(TABBABLE)].filter(
      (el) =>
        el.closest(GRAPH) === element &&
        !el.closest("[hidden], [aria-hidden='true']")
    ),
  ]
}

/**
 * React Flow's words for screen readers (spec 6.10), as the editor works:
 * Tab goes through the items, Enter opens a task or edits the words.
 */
const ARIA_LABELS = {
  "node.a11yDescription.default":
    "Tab and Shift+Tab go through the items. Enter opens a task or edits the item's words, Space selects it, the arrow keys move what is selected, Delete takes it off the canvas.",
  "node.a11yDescription.keyboardDisabled":
    "Tab and Shift+Tab go through the items. Enter opens a task or edits the item's words, Space selects it, the arrow keys move what is selected, Delete takes it off the canvas.",
  "edge.a11yDescription.default": "Space selects the line, Delete removes it.",
} satisfies Partial<AriaLabelConfig>

/** The same words for the view without editing (#227): it only looks. */
const VIEW_ARIA_LABELS = {
  "node.a11yDescription.default":
    "Tab and Shift+Tab go through the items. Enter opens a card's task, the arrow keys move the view.",
  "node.a11yDescription.keyboardDisabled":
    "Tab and Shift+Tab go through the items. Enter opens a card's task, the arrow keys move the view.",
  "edge.a11yDescription.default": "A line between two items.",
} satisfies Partial<AriaLabelConfig>

const isSection = (item: Item | undefined): item is Section =>
  item?.kind === "section"

/** A note or a text (#222): drawn by its words, with no task. */
const isElement = (item: Item | undefined): item is Note | Text =>
  item?.kind === "note" || item?.kind === "text"

const isShape = (item: Item | undefined): item is Shape =>
  item?.kind === "shape"

/**
 * The layer over every item but sections, for a new card, note, text or
 * shape: a card put on a filled shape is drawn over it, not hidden.
 */
function topLayer(items: Iterable<Item>): number {
  let top = 0
  for (const i of items) if (!isSection(i)) top = Math.max(top, i.z)
  return top + 1
}

/** An item with words to edit: a note, a text or a shape (#223). */
const isWritable = (item: Item | undefined): item is Note | Text | Shape =>
  isElement(item) || isShape(item)

/**
 * The size to save for a note or a text, from its measured size: whole
 * pixels, a note within its limits (spec 6.6).
 */
function elementSize(
  item: Note | Text,
  size: { width: number; height: number }
): { width: number; height: number } {
  const width = Math.round(size.width)
  const height = Math.round(size.height)
  return item.kind === "note"
    ? {
        width: Math.min(Math.max(width, NOTE_MIN_WIDTH), NOTE_MAX_WIDTH),
        height: Math.max(height, NOTE_MIN_HEIGHT),
      }
    : {
        width: Math.max(width, TEXT_MIN_WIDTH),
        height: Math.max(height, TEXT_MIN_HEIGHT),
      }
}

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
  onDropped: (count: number) => void,
  onUnnested: (count: number) => void,
  onUnprojected: (count: number) => void,
  onLinesDropped: (count: number) => void
): [CanvasSaver, SaverState] {
  const queryClient = useQueryClient()
  const [saver] = useState(() => new CanvasSaver({ canvasId, queryClient }))
  useEffect(() => {
    saver.setOnDropped(onDropped)
    saver.setOnUnnested(onUnnested)
    saver.setOnUnprojected(onUnprojected)
    saver.setOnLinesDropped(onLinesDropped)
  })
  useEffect(() => {
    saver.start()
    return () => saver.dispose()
  }, [saver])
  const state = useSyncExternalStore(saver.subscribe, saver.getSnapshot)
  return [saver, state]
}

/** The items and lines drawn with these changes over what the server has. */
function drawnWith(saver: CanvasSaver, changes: Edited): Drawn {
  const server = saver.server()
  const items = itemsOf(server.items, changes.overlay)
  const lines = connectorsOf(
    server.items,
    server.connectors,
    changes.connectors,
    new Set(items.map((i) => i.clientId))
  )
  return {
    items: new Map(items.map((i) => [i.clientId, i])),
    lines: new Map(lines.map((l) => [l.clientId, l])),
  }
}

/** The open canvas's Undo history (#225), made from the saver's edits. */
function useCanvasHistory(
  saver: CanvasSaver
): [CanvasHistory<Edited>, HistoryState] {
  const [history] = useState(
    () =>
      new CanvasHistory<Edited>(
        (changes) => drawnWith(saver, changes),
        (changes) => [changes.overlay, changes.connectors]
      )
  )
  useEffect(() => {
    saver.setOnEdit(history.edited)
    return () => saver.setOnEdit(undefined)
  }, [saver, history])
  const state = useSyncExternalStore(history.subscribe, history.getSnapshot)
  return [history, state]
}

/** The fields that make an item look as it does, for Undo. */
function fieldsOf(item: Item): Fields {
  return {
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    z: item.z,
    parent: item.parent,
    ...(item.kind === "task" ? {} : { data: item.data }),
  }
}

/** Whether an event comes from a field the user types in. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("input, textarea, select, [contenteditable='true']") !== null
  )
}

/**
 * The last copy made in this tab, for a paste with nothing on the system
 * clipboard (a browser that keeps it from the page), and how many times
 * each copy was pasted on each canvas: each paste lands a step further.
 */
let lastCopy: string | null = null
const pasteCounts = new Map<string, number>()

/**
 * The background's dots, and the pane marked with how much of each item to
 * draw at this zoom (#228, zoom-detail.ts): data-detail="far" or
 * "farthest", none at full detail.
 * An attribute and CSS, not props: crossing 50 % or 25 % draws none of the
 * nodes again.
 */
function ZoomDetail({ pane }: { pane: RefObject<HTMLDivElement | null> }) {
  const detail = useStore((s) => detailAt(s.transform[2]))
  useEffect(() => {
    const element = pane.current
    if (!element) return
    if (detail === "full") element.removeAttribute("data-detail")
    else element.setAttribute("data-detail", detail)
  }, [detail, pane])
  // The dots spread out far out (dotGap), redrawn only when the detail
  // changes, not on every frame of a zoom.
  return (
    <Background
      variant={BackgroundVariant.Dots}
      gap={dotGap(detail)}
      size={1.5}
    />
  )
}

/** The alignment guides while items are dragged (#225, spec 6.2). */
function Guides({ guides }: { guides: readonly Guide[] }) {
  const zoom = useStore((s) => s.transform[2])
  if (guides.length === 0) return null
  const thickness = 1 / zoom
  return (
    <ViewportPortal>
      {guides.map((g) => (
        <div
          key={`${g.axis}${g.at}`}
          aria-hidden="true"
          className="canvas-guide pointer-events-none absolute"
          style={
            g.axis === "x"
              ? {
                  left: g.at - thickness / 2,
                  top: g.from,
                  width: thickness,
                  height: g.to - g.from,
                }
              : {
                  left: g.from,
                  top: g.at - thickness / 2,
                  width: g.to - g.from,
                  height: thickness,
                }
          }
        />
      ))}
    </ViewportPortal>
  )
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

/** The notice under the canvas: what just happened, and its Undo or offer. */
type Notice = { text: string; action?: { label: string; run(): void } }

/** Where a card lay before a move, to put it back; null: it was not on the canvas. */
type Before = { x: number; y: number; parent: string | null } | null

/** "“title”" for one move, "N tasks" for more. */
function whatMoved(moves: readonly ProjectMove[]) {
  return moves.length === 1 ? `“${moves[0].title}”` : `${moves.length} tasks`
}

/** The one project of these moves, or "their sections' projects". */
function whereTo(moves: readonly ProjectMove[]) {
  const names = new Set(moves.map((m) => m.to.name))
  return names.size === 1 ? [...names][0] : "their sections' projects"
}

function NoticeBar({ notice, onClose }: { notice: Notice; onClose(): void }) {
  return (
    <div
      role="region"
      aria-label="Notice"
      className="absolute bottom-3 left-1/2 z-10 flex max-w-[min(32rem,calc(100%-1.5rem))] -translate-x-1/2 items-center gap-2 rounded-lg border bg-card p-1.5 pl-3 text-sm shadow-sm"
    >
      <span className="min-w-0 flex-1">{notice.text}</span>
      {notice.action && (
        <Button size="sm" variant="outline" onClick={notice.action.run}>
          {notice.action.label}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss notice"
        onClick={onClose}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  )
}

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
 * A selected item's width or height as a number field: the way to resize
 * without dragging (spec 6.10), for a card's width (200–480) and a shape's
 * sides (#223). Enter or leaving the field saves it, within min–max;
 * Escape puts the item's size back.
 */
function SizeField({
  label,
  value: width,
  min,
  max,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  onChange(value: number): void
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
    const next = Math.min(Math.max(Math.round(value), min), max)
    setDraft(String(next))
    if (next !== Math.round(width)) onChange(next)
  }
  return (
    <label className="flex items-center gap-1.5 text-muted-foreground">
      {label}
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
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

/**
 * A selected section's width and height (spec 6.10): resizing without
 * dragging its corner. A collapsed section shows only its header, so only
 * its width.
 */
function SectionSize({
  section,
  onResize,
}: {
  section: Section
  onResize(size: { width?: number; height?: number }): void
}) {
  return (
    <>
      <SizeField
        label="Width"
        min={SECTION_MIN_WIDTH}
        max={SECTION_MAX_SIZE}
        value={section.width}
        onChange={(width) => onResize({ width })}
      />
      {!section.data.collapsed && (
        <SizeField
          label="Height"
          min={SECTION_MIN_HEIGHT}
          max={SECTION_MAX_SIZE}
          value={section.height}
          onChange={(height) => onResize({ height })}
        />
      )}
    </>
  )
}

/**
 * The left tool bar (spec 5.3): Select (V), Task (K), Note (N), Text (T),
 * Shape (S), Section (F), Pen (P), Eraser (E) and Connector (C) for now.
 */
function ToolBar({ tool, onTool }: { tool: Tool; onTool(tool: Tool): void }) {
  const tools = [
    { id: "select", label: "Select", key: "V", Icon: MousePointer2Icon },
    { id: "task", label: "Task", key: "K", Icon: SquarePlusIcon },
    { id: "note", label: "Note", key: "N", Icon: StickyNoteIcon },
    { id: "text", label: "Text", key: "T", Icon: TypeIcon },
    { id: "shape", label: "Shape", key: "S", Icon: SquareIcon },
    { id: "section", label: "Section", key: "F", Icon: SquareDashedIcon },
    { id: "pen", label: "Pen", key: "P", Icon: PencilLineIcon },
    { id: "eraser", label: "Eraser", key: "E", Icon: EraserIcon },
    { id: "connector", label: "Connector", key: "C", Icon: SplineIcon },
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
 * Over the canvas (under its panels) while the Section or the Shape tool is
 * on: a drag draws a section's or a shape's frame, a click puts one of the
 * usual size there. In screen pixels of the pane; the editor turns the
 * frame into canvas coordinates. `square` says Shift was held as the drag
 * ended. Over the hint, `children` may offer choices (the kind of shape).
 */
function FrameDrawer({
  hint,
  frameClassName,
  evenSides = false,
  onDraw,
  children,
}: {
  hint: string
  frameClassName: string
  /** Shift draws even sides: the frame shown follows it as the pointer moves. */
  evenSides?: boolean
  onDraw(
    from: { x: number; y: number },
    to: { x: number; y: number },
    square: boolean
  ): void
  children?: ReactNode
}) {
  const [start, setStart] = useState<{ x: number; y: number } | null>(null)
  const [end, setEnd] = useState<{ x: number; y: number } | null>(null)
  const [shift, setShift] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useViewGestures(box)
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
      data-tool-layer
      // Inside React Flow, above the nodes (4) and under its panels (5): the
      // tool bar, zoom buttons and selection bar stay usable.
      className="absolute inset-0 z-[4] cursor-crosshair touch-none select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setStart(local(event))
        setEnd(local(event))
      }}
      onPointerMove={(event) => {
        if (!start) return
        setEnd(local(event))
        setShift(event.shiftKey)
      }}
      onPointerUp={(event) => {
        if (!start) return
        const last = local(event)
        setStart(null)
        setEnd(null)
        onDraw(client(start), client(last), event.shiftKey)
      }}
    >
      <div
        className={cn(
          "absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-card py-1 pr-3 pl-1 text-sm text-muted-foreground shadow-xs",
          // A hint alone lets the press through; one with choices keeps it,
          // so a press beside a choice draws nothing under the card.
          !children && "pointer-events-none"
        )}
        onPointerDown={
          children ? (event) => event.stopPropagation() : undefined
        }
        onPointerUp={children ? (event) => event.stopPropagation() : undefined}
      >
        {children}
        <p className={cn("pointer-events-none py-0.5", !children && "pl-2")}>
          {hint}
        </p>
      </div>
      {start && end && (
        <div
          aria-hidden="true"
          data-testid="drawn-frame"
          className={cn(
            "absolute border-2 border-dashed border-primary bg-primary/10",
            frameClassName
          )}
          style={(({ x, y, width, height }) => ({
            left: x,
            top: y,
            width,
            height,
          }))(drawnFrame(start, end, evenSides && shift))}
        />
      )}
    </div>
  )
}

/**
 * The kinds of shape over the canvas while the Shape tool is on (#223): the
 * one picked is what the next drag or click draws. A radio group: Tab
 * reaches the picked kind, the arrow keys pick another, Escape puts the
 * tool away as on the canvas.
 */
function ShapeKinds({
  kind,
  onKind,
  onEscape,
}: {
  kind: ShapeKind
  onKind(kind: ShapeKind): void
  onEscape(): void
}) {
  const group = useRef<HTMLDivElement>(null)
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onEscape()
      return
    }
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0
    if (step === 0) return
    event.preventDefault()
    const at = SHAPE_KINDS.findIndex((k) => k.value === kind)
    const next =
      SHAPE_KINDS[(at + step + SHAPE_KINDS.length) % SHAPE_KINDS.length]
    onKind(next.value)
    group.current
      ?.querySelector<HTMLElement>(`[data-kind="${next.value}"]`)
      ?.focus()
  }
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label="Kind of shape"
      className="flex gap-0.5"
      onKeyDown={onKeyDown}
    >
      {SHAPE_KINDS.map(({ value, name }) => (
        <Button
          key={value}
          role="radio"
          data-kind={value}
          aria-checked={kind === value}
          aria-label={name}
          title={name}
          tabIndex={kind === value ? 0 : -1}
          size="icon-sm"
          variant={kind === value ? "secondary" : "ghost"}
          onClick={() => onKind(value)}
        >
          <ShapeIcon kind={value} />
        </Button>
      ))}
    </div>
  )
}

/** A small drawing of a kind of shape, for buttons and menus. */
function ShapeIcon({ kind }: { kind: ShapeKind }) {
  const shape =
    kind === "ellipse" ? (
      <ellipse cx="12" cy="12" rx="9" ry="7" />
    ) : kind === "diamond" ? (
      <polygon points="12,3 21,12 12,21 3,12" />
    ) : (
      <rect
        x="3"
        y="5"
        width="18"
        height="14"
        rx={kind === "rounded" ? 4 : 0.5}
      />
    )
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      className="size-4"
    >
      {shape}
    </svg>
  )
}

/**
 * Over the canvas (under its panels) while the Task, Note or Text tool is
 * on: a click opens Quick Create's field there, or puts a note or a text
 * there. In screen pixels, as FrameDrawer.
 */
function Placer({
  hint,
  onPlace,
}: {
  hint: string
  onPlace(point: { x: number; y: number }): void
}) {
  const box = useRef<HTMLDivElement>(null)
  useViewGestures(box)
  return (
    <div
      ref={box}
      data-tool-layer
      // As FrameDrawer: above the nodes (4), under React Flow's panels (5).
      className="absolute inset-0 z-[4] cursor-crosshair touch-none select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        // The field that opens takes the focus; the pane must not take it back.
        event.preventDefault()
        onPlace({ x: event.clientX, y: event.clientY })
      }}
    >
      <p className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-lg border bg-card px-3 py-1.5 text-sm text-muted-foreground shadow-xs">
        {hint}
      </p>
    </div>
  )
}

/**
 * While Space is held on the canvas (#408): a hand over it, above the
 * tools' layers and the items, under React Flow's panels. The left button
 * drags the view there (panWithLeft), the wheel and the middle button do
 * as under a tool (passViewGestures); nothing under it is drawn, erased,
 * selected or moved. Space's release takes it off, and the tool that was
 * on is there again with its cursor.
 */
function SpaceHand({
  scope,
  on,
}: {
  scope: RefObject<HTMLElement | null>
  /** Off in the view without editing (#227): a drag pans there anyway. */
  on: boolean
}) {
  return useSpaceHeld(scope, on) ? <HandLayer /> : null
}

function HandLayer() {
  const box = useRef<HTMLDivElement>(null)
  const [grabbing, setGrabbing] = useState(false)
  useViewGestures(box)
  useEffect(() => {
    const element = box.current
    return element ? panWithLeft(element, setGrabbing) : undefined
  }, [])
  return (
    <div
      ref={box}
      data-testid="hand-layer"
      aria-hidden="true"
      // As FrameDrawer: above the nodes (4), under React Flow's panels (5);
      // after the tools' layers, so over them.
      className={cn(
        "absolute inset-0 z-[4] touch-none select-none",
        grabbing ? "cursor-grabbing" : "cursor-grab"
      )}
    />
  )
}

/** The hint over the canvas while a tool is on; `children` are its choices. */
function ToolHint({ hint, children }: { hint: string; children?: ReactNode }) {
  return (
    <div
      className={cn(
        "absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg border bg-card py-1 pr-3 pl-1 text-sm text-muted-foreground shadow-xs",
        !children && "pointer-events-none"
      )}
      // A press on the choices draws or erases nothing under the card.
      onPointerDown={children ? (event) => event.stopPropagation() : undefined}
      onPointerUp={children ? (event) => event.stopPropagation() : undefined}
    >
      {children}
      <p className={cn("pointer-events-none py-0.5", !children && "pl-2")}>
        {hint}
      </p>
    </div>
  )
}

/** The pointer's positions of one move, the browser's in-between ones too. */
function movesOf(event: PointerEvent): { x: number; y: number }[] {
  const all = event.nativeEvent.getCoalescedEvents?.() ?? []
  const moves = all.length > 0 ? all : [event.nativeEvent]
  return moves.map((e) => ({ x: e.clientX, y: e.clientY }))
}

/**
 * Over the canvas (under its panels) while the Pen tool is on (#224, spec
 * 10): collects the pointer's moves of one press and shows the line as it
 * is drawn (with Shift, straight from where it started). On release it
 * hands the points, in screen pixels, to the editor. Over the hint,
 * `children` pick the thickness and color.
 */
function PenLayer({
  size,
  color,
  onStroke,
  children,
}: {
  size: DrawingSize
  color: DrawingColor
  onStroke(points: { x: number; y: number }[], straight: boolean): void
  children?: ReactNode
}) {
  const zoom = useStore((state) => state.transform[2])
  const box = useRef<HTMLDivElement>(null)
  useViewGestures(box)
  const points = useRef<{ x: number; y: number }[] | null>(null)
  const [path, setPath] = useState<string | null>(null)
  const show = (straight: boolean) => {
    const all = points.current
    if (!all || all.length === 0) return
    const rect = box.current!.getBoundingClientRect()
    const shown = straight ? [all[0], all.at(-1)!] : all
    setPath(
      strokePath(
        (shown.length === 1 ? [shown[0], shown[0]] : shown).map(
          (p): [number, number] => [p.x - rect.left, p.y - rect.top]
        )
      )
    )
  }
  return (
    <div
      ref={box}
      data-tool-layer
      data-testid="pen-layer"
      // As FrameDrawer: above the nodes (4), under React Flow's panels (5).
      className="absolute inset-0 z-[4] cursor-crosshair touch-none select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        points.current = [{ x: event.clientX, y: event.clientY }]
        show(event.shiftKey)
      }}
      onPointerMove={(event) => {
        if (!points.current) return
        points.current.push(...movesOf(event))
        show(event.shiftKey)
      }}
      onPointerUp={(event) => {
        const drawn = points.current
        if (!drawn) return
        points.current = null
        setPath(null)
        onStroke(drawn, event.shiftKey)
      }}
      onPointerCancel={() => {
        points.current = null
        setPath(null)
      }}
    >
      <ToolHint hint="Draw with the pointer, Shift for a straight line. Esc to stop.">
        {children}
      </ToolHint>
      {path !== null && (
        <svg
          aria-hidden="true"
          data-testid="pen-stroke"
          className={cn(
            "canvas-drawing canvas-text pointer-events-none absolute inset-0 h-full w-full overflow-visible",
            `canvas-text-${color}`
          )}
        >
          <path d={path} strokeWidth={strokeWidth(size) * zoom} />
        </svg>
      )}
    </div>
  )
}

/** The thicknesses and colors over the canvas while the Pen tool is on (#224). */
function PenOptions({
  size,
  color,
  onSize,
  onColor,
}: {
  size: DrawingSize
  color: DrawingColor
  onSize(size: DrawingSize): void
  onColor(color: DrawingColor): void
}) {
  return (
    <div className="flex items-center gap-1">
      <div role="group" aria-label="Thickness" className="flex gap-0.5">
        {DRAWING_SIZES.map(({ value, name, width }) => (
          <Button
            key={value}
            type="button"
            size="icon-sm"
            variant={size === value ? "secondary" : "ghost"}
            aria-label={name}
            aria-pressed={size === value}
            title={name}
            onClick={() => onSize(value)}
          >
            <span
              aria-hidden="true"
              className="block w-4 rounded-full bg-current"
              style={{ height: width }}
            />
          </Button>
        ))}
      </div>
      <NativeSelect
        aria-label="Pen color"
        value={color}
        onChange={(event) => onColor(event.target.value as DrawingColor)}
        size="sm"
      >
        {DRAWING_COLORS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}

/** How far from the pointer the eraser reaches, in screen pixels. */
const ERASER_RADIUS = 8

/**
 * Over the canvas (under its panels) while the Eraser tool is on (#224): a
 * press, and every move while pressed, hands the editor the stretch the
 * pointer went over (screen pixels), so it can mark the strokes touched;
 * the release erases them, and a cancelled press or the tool put away
 * forgets them. A ring shows how far it reaches.
 */
function EraserLayer({
  onTouch,
  onDone,
  onCancel,
}: {
  onTouch(from: { x: number; y: number }, to: { x: number; y: number }): void
  onDone(): void
  onCancel(): void
}) {
  const box = useRef<HTMLDivElement>(null)
  useViewGestures(box)
  const last = useRef<{ x: number; y: number } | null>(null)
  const [ring, setRing] = useState<{ x: number; y: number } | null>(null)
  // The tool put away mid-press (Esc, another tool): what it touched stays.
  useEffect(() => onCancel, [onCancel])
  const local = (p: { x: number; y: number }) => {
    const rect = box.current!.getBoundingClientRect()
    return { x: p.x - rect.left, y: p.y - rect.top }
  }
  return (
    <div
      ref={box}
      data-tool-layer
      data-testid="eraser-layer"
      className="absolute inset-0 z-[4] cursor-none touch-none select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        const at = { x: event.clientX, y: event.clientY }
        last.current = at
        onTouch(at, at)
      }}
      onPointerMove={(event) => {
        setRing(local({ x: event.clientX, y: event.clientY }))
        if (!last.current) return
        for (const at of movesOf(event)) {
          onTouch(last.current, at)
          last.current = at
        }
      }}
      onPointerUp={() => {
        if (!last.current) return
        last.current = null
        onDone()
      }}
      onPointerCancel={() => {
        last.current = null
        onCancel()
      }}
      onPointerLeave={() => setRing(null)}
    >
      <ToolHint hint="Drag over strokes to erase them. Esc to stop." />
      {ring && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-full border-2 border-foreground/60 bg-background/40"
          style={{
            left: ring.x - ERASER_RADIUS,
            top: ring.y - ERASER_RADIUS,
            width: ERASER_RADIUS * 2,
            height: ERASER_RADIUS * 2,
          }}
        />
      )}
    </div>
  )
}

/**
 * Over the canvas (under its panels) while the Connector tool is on: a drag
 * from one item to another joins them with a line (spec 6.7). In screen
 * pixels, as FrameDrawer; the editor finds the items under the points.
 */
function ConnectorDrawer({
  itemAt,
  onConnect,
}: {
  itemAt(point: { x: number; y: number }): string | undefined
  onConnect(source: string, target: string): void
}) {
  const [start, setStart] = useState<{
    x: number
    y: number
    id: string
  } | null>(null)
  const [end, setEnd] = useState<{ x: number; y: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useViewGestures(box)
  const local = (event: PointerEvent) => {
    const rect = box.current!.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }
  return (
    <div
      ref={box}
      data-tool-layer
      // As FrameDrawer: above the nodes (4), under React Flow's panels (5).
      className="absolute inset-0 z-[4] cursor-crosshair touch-none select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        const id = itemAt({ x: event.clientX, y: event.clientY })
        if (id === undefined) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setStart({ ...local(event), id })
        setEnd(local(event))
      }}
      onPointerMove={(event) => start && setEnd(local(event))}
      // A cancelled touch (a scroll, a second finger) draws nothing.
      onPointerCancel={() => {
        setStart(null)
        setEnd(null)
      }}
      onPointerUp={(event) => {
        if (!start) return
        setStart(null)
        setEnd(null)
        const target = itemAt({ x: event.clientX, y: event.clientY })
        if (target !== undefined && target !== start.id) {
          onConnect(start.id, target)
        }
      }}
    >
      <p className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-lg border bg-card px-3 py-1.5 text-sm text-muted-foreground shadow-xs">
        Drag from one item to another to connect them. Esc to stop.
      </p>
      {start && end && (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
        >
          <line
            x1={start.x}
            y1={start.y}
            x2={end.x}
            y2={end.y}
            className="stroke-primary"
            strokeWidth={2}
            strokeDasharray="6 5"
          />
        </svg>
      )}
    </div>
  )
}

const ARROWS: readonly { value: Arrows; label: string }[] = [
  { value: "end", label: "Arrow at the end" },
  { value: "both", label: "Arrows at both ends" },
  { value: "none", label: "No arrows" },
]

/**
 * The label of a selected line: saved when the field is left or Enter is
 * pressed, Escape puts the saved one back.
 */
function LabelField({
  label,
  onChange,
}: {
  label: string
  onChange(label: string): void
}) {
  const [draft, setDraft] = useState(label)
  const [shown, setShown] = useState(label)
  if (label !== shown) {
    setShown(label)
    setDraft(label)
  }
  const save = () => {
    const next = draft.trim()
    if (next !== label) onChange(next)
    else setDraft(label)
  }
  return (
    <Input
      aria-label="Label"
      placeholder="Label"
      maxLength={LABEL_MAX}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save()
        if (event.key === "Escape") setDraft(label)
      }}
      className="h-7 w-36"
    />
  )
}

/** The bar of a selected line: its arrows, line, color and label. */
function ConnectorBar({
  line,
  name,
  onChange,
  onRemove,
}: {
  line: Connector
  name: string
  onChange(data: ConnectorData): void
  onRemove(): void
}) {
  const data = line.data
  const set = (fields: Partial<ConnectorData>) =>
    onChange({ ...data, ...fields })
  return (
    <Panel
      position="top-center"
      className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-1 pl-3 text-sm shadow-xs"
      role="toolbar"
      aria-label={name}
    >
      <span className="whitespace-nowrap text-muted-foreground">
        1 line selected
      </span>
      <NativeSelect
        aria-label="Arrows"
        value={data.arrows}
        onChange={(event) => set({ arrows: event.target.value as Arrows })}
        size="sm"
      >
        {ARROWS.map((a) => (
          <NativeSelectOption key={a.value} value={a.value}>
            {a.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Button
        size="sm"
        variant="ghost"
        aria-pressed={data.line === "dashed"}
        onClick={() =>
          set({ line: data.line === "dashed" ? "solid" : "dashed" })
        }
      >
        Dashed
      </Button>
      <NativeSelect
        aria-label="Color"
        value={data.color}
        onChange={(event) =>
          set({ color: event.target.value as ConnectorData["color"] })
        }
        size="sm"
      >
        {CONNECTOR_COLORS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <LabelField
        key={line.clientId}
        label={data.label}
        onChange={(label) => set({ label })}
      />
      <Button size="sm" variant="ghost" onClick={onRemove}>
        Remove line
      </Button>
    </Panel>
  )
}

/**
 * What the selection bar offers for one note (#222): its color, Edit and
 * "Convert to task" (spec 6.4; off for an empty note, there is nothing to
 * make a task of).
 */
function NoteControls({
  note,
  converting,
  editing,
  onColor,
  onEdit,
  onConvert,
}: {
  note: Note
  converting: boolean
  /** Being typed in: its text is saved as Convert is pressed. */
  editing: boolean
  onColor(color: NoteColor): void
  onEdit(): void
  onConvert(): void
}) {
  const empty = !editing && note.data.text.trim() === ""
  return (
    <>
      <NativeSelect
        aria-label="Color"
        value={note.data.color}
        onChange={(event) => onColor(event.target.value as NoteColor)}
        size="sm"
      >
        {NOTE_COLORS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Button size="sm" variant="ghost" onClick={onEdit}>
        <PencilIcon data-icon="inline-start" aria-hidden="true" />
        Edit
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={empty || converting}
        title={empty ? "Write something in the note first" : undefined}
        onClick={onConvert}
      >
        {converting ? (
          <LoaderCircleIcon
            data-icon="inline-start"
            aria-hidden="true"
            className="animate-spin"
          />
        ) : (
          <ListPlusIcon data-icon="inline-start" aria-hidden="true" />
        )}
        Convert to task
      </Button>
    </>
  )
}

/** What the selection bar offers for one text (#222): size, bold, color, Edit. */
function TextControls({
  text,
  onChange,
  onEdit,
}: {
  text: Text
  onChange(data: Partial<Text["data"]>): void
  onEdit(): void
}) {
  return (
    <>
      <NativeSelect
        aria-label="Size"
        value={text.data.size}
        onChange={(event) => onChange({ size: event.target.value as TextSize })}
        size="sm"
      >
        {TEXT_SIZES.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Button
        size="icon-sm"
        variant={text.data.bold ? "secondary" : "ghost"}
        aria-label="Bold"
        title="Bold"
        aria-pressed={text.data.bold}
        onClick={() => onChange({ bold: !text.data.bold })}
      >
        <BoldIcon aria-hidden="true" />
      </Button>
      <NativeSelect
        aria-label="Color"
        value={text.data.color}
        onChange={(event) =>
          onChange({ color: event.target.value as TextColor })
        }
        size="sm"
      >
        {TEXT_COLORS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Button size="sm" variant="ghost" onClick={onEdit}>
        <PencilIcon data-icon="inline-start" aria-hidden="true" />
        Edit
      </Button>
    </>
  )
}

/** What the selection bar offers for one stroke (#224): thickness and color. */
function DrawingControls({
  drawing,
  onChange,
}: {
  drawing: Drawing
  onChange(data: Partial<Drawing["data"]>): void
}) {
  return (
    <>
      <NativeSelect
        aria-label="Thickness"
        value={drawing.data.size}
        onChange={(event) =>
          onChange({ size: event.target.value as DrawingSize })
        }
        size="sm"
      >
        {DRAWING_SIZES.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Color"
        value={drawing.data.color}
        onChange={(event) =>
          onChange({ color: event.target.value as DrawingColor })
        }
        size="sm"
      >
        {DRAWING_COLORS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </>
  )
}

/** What the selection bar offers for one shape (#223): kind, fill, border, Edit. */
function ShapeControls({
  shape,
  onChange,
  onResize,
  onEdit,
}: {
  shape: Shape
  onChange(data: Partial<Shape["data"]>): void
  onResize(size: { width?: number; height?: number }): void
  onEdit(): void
}) {
  return (
    <>
      <NativeSelect
        aria-label="Shape"
        value={shape.data.shape}
        onChange={(event) =>
          onChange({ shape: event.target.value as ShapeKind })
        }
        size="sm"
      >
        {SHAPE_KINDS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Fill"
        value={shape.data.fill}
        onChange={(event) =>
          onChange({ fill: event.target.value as ShapeFill })
        }
        size="sm"
      >
        {SHAPE_FILLS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Border"
        value={shape.data.border}
        onChange={(event) =>
          onChange({ border: event.target.value as ShapeBorder })
        }
        size="sm"
      >
        {SHAPE_BORDERS.map((c) => (
          <NativeSelectOption key={c.value} value={c.value}>
            {c.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <SizeField
        label="Width"
        min={SHAPE_MIN_SIZE}
        max={SHAPE_MAX_SIZE}
        value={shape.width}
        onChange={(width) => onResize({ width })}
      />
      <SizeField
        label="Height"
        min={SHAPE_MIN_SIZE}
        max={SHAPE_MAX_SIZE}
        value={shape.height}
        onChange={(height) => onResize({ height })}
      />
      <Button size="sm" variant="ghost" onClick={onEdit}>
        <PencilIcon data-icon="inline-start" aria-hidden="true" />
        Edit
      </Button>
    </>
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
  // Only the items on screen go in the page, except far out on a canvas
  // of up to 1000 items (#371, onlyVisibleAt). Putting all of them in is
  // one long frame, so it waits until the view stops moving (a zoom out
  // goes on putting in only what comes on screen, as near), and React
  // renders it when it has time (a transition); culling again may come at
  // any time.
  const culled = useRef(true)
  const zoomCulling = useStore((s) =>
    onlyVisibleAt(s.transform[2], culled.current)
  )
  const [culling, setCulling] = useState(true)
  const viewMoving = useRef(false)
  useEffect(() => {
    culled.current = zoomCulling
    // No transition when nothing changes: one at the opening, while the
    // editor's first render was still going on, let a note's measured size
    // be saved in the middle of its first edit (Node 24, about 1 in 10).
    if (zoomCulling === culling) return
    if (zoomCulling || !viewMoving.current) {
      startTransition(() => setCulling(zoomCulling))
    }
  }, [zoomCulling, culling])
  const navigate = useNavigate()
  const { search } = useLocation()
  const { theme } = useTheme()
  const tz = useSettings().data?.timezone ?? browserTimezone()
  const board = useBoardTasks()
  const projects = useProjectOptions()
  const [announcement, setAnnounced] = useState("")
  /**
   * Says `text` in the live region (spec 6.10). The same words twice in a
   * row are said twice: the region's text changes (a no-break space more or
   * less), which a screen reader takes as a new message.
   */
  const setAnnouncement = useCallback(
    (text: string) =>
      setAnnounced((said) => (said === text ? `${text}\u00a0` : text)),
    []
  )
  const [problem, setProblem] = useState<string | null>(null)
  const [saver, saved] = useCanvasSaver(
    canvasId,
    (count) =>
      setAnnouncement(
        count === 1
          ? "A card could not be added: its task is gone or already on the canvas."
          : `${count} cards could not be added: their tasks are gone or already on the canvas.`
      ),
    () =>
      setProblem(
        "Sections changed in another tab, so a section could not go where you put it. It stays where it was."
      ),
    (count) =>
      setProblem(
        count === 1
          ? "Its project was deleted, so the new project section is a plain section."
          : "Their projects were deleted, so the new project sections are plain sections."
      ),
    (count) =>
      setProblem(
        count === 1
          ? "A line was not saved: an item it joins was removed in another tab."
          : `${count} lines were not saved: items they join were removed in another tab.`
      )
  )
  const [history, undoState] = useCanvasHistory(saver)
  const changeProject = useChangeTaskProject()
  const queryClient = useQueryClient()
  // The card goes in as soon as the task is on the board, not after every
  // tasks query has reloaded.
  const createTask = useCreateTask({ waitForReload: false })
  const deleteTask = useDeleteTask()
  // What the moves' answers and Undo read later (itemsNow, undoMoves).
  const latest = useRef<{
    serverItems: CanvasDetail["items"]
    tasksById: ReadonlyMap<number, Task>
    projectById: ReadonlyMap<number, Project>
    board: readonly Task[]
    measured: Record<string, { width: number; height: number }>
    lines: readonly Connector[]
  }>(null)
  // The cards' "Move task back" and "Take card out of section", read when
  // pressed: the nodes keep the same data between renders (memo).
  const cardActions = useRef<{
    moveBack(card: Card, project: Project): void
    takeOut(card: Card): void
  }>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  /** The window's width class (#227, spec 6.11, layout.ts). */
  const layout = useCanvasLayout()
  /** Narrower than 768 px: the canvas is shown, not edited. */
  const viewOnly = layout === "view"
  /** Narrower than 1024 px: the panels lie over the canvas. */
  const overCanvas = layout !== "full"
  // Beside a full editor the Tasks panel starts open; over a narrower
  // canvas it would hide most of it, so it waits for its button.
  const [panelOpen, setPanelOpen] = useState(layout === "full")
  const panelButton = useRef<HTMLButtonElement>(null)
  // Off on a phone, where it would cover much of a small canvas; its
  // button turns it on.
  const [minimap, setMinimap] = useState(layout !== "view")
  /** The Outline (#226, spec 6.10) is shown beside the canvas. */
  const [outlineOpen, setOutlineOpen] = useState(false)
  const outlineButton = useRef<HTMLButtonElement>(null)
  const keysId = useId()
  const panelId = useId()
  const [measured, setMeasured] = useState<
    Record<string, { width: number; height: number }>
  >({})
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  /** The selected lines (#221), by client_id. */
  const [selectedLines, setSelectedLines] = useState<ReadonlySet<string>>(
    new Set()
  )
  const [live, setLive] = useState<Record<string, Live>>({})
  const [tool, setTool] = useState<Tool>("select")
  /** The section whose name is being edited. */
  const [renaming, setRenaming] = useState<string | null>(null)
  /** The section a dragged item would land in. */
  const [target, setTarget] = useState<string | null>(null)
  /** What landing there does, if it moves a task ("Move to Backend"). */
  const [targetLabel, setTargetLabel] = useState<string | undefined>()
  /** Quick Create's field: the canvas point its card goes to. */
  const [quick, setQuick] = useState<{ x: number; y: number } | null>(null)
  /** The note, text or shape whose words are being edited (#222, #223). */
  const [editing, setEditing] = useState<string | null>(null)
  /** The kind of shape the Shape tool draws next (#223). */
  const [shapeKind, setShapeKind] = useState<ShapeKind>("rectangle")
  /** The thickness and color the Pen draws with next (#224). */
  const [penSize, setPenSize] = useState<DrawingSize>(DEFAULT_DRAWING.size)
  const [penColor, setPenColor] = useState<DrawingColor>(DEFAULT_DRAWING.color)
  /**
   * Strokes the eraser has touched in this press: they go on release. The
   * ref is the record, written at once on every move, so a release that
   * comes before React draws again still finds the last stroke touched;
   * the state only fades them.
   */
  const erasingNow = useRef<Set<string>>(new Set())
  const [erasing, setErasing] = useState<ReadonlySet<string>>(new Set())
  /** Forgets the strokes touched: the press was cancelled or the tool put away. */
  const forgetErasing = useCallback(() => {
    erasingNow.current = new Set()
    setErasing(new Set())
  }, [])
  /** The note being turned into a task, while its task is made. */
  const [converting, setConverting] = useState<string | null>(null)
  /**
   * Notes and texts made, edited or restyled here: their stored size
   * follows the size React Flow measures (see the effect below). Only
   * these, so the size an item has in another browser (another font) never
   * makes a save on load.
   */
  const resized = useRef(new Set<string>())
  /** Items waiting for "Remove section only / and its contents". */
  const [removing, setRemoving] = useState<string[] | null>(null)
  // The window crossed 1024 or 768 px (resized, a phone or tablet turned):
  // the Tasks panel follows the new layout as on a first visit, and the
  // view without editing puts the tool, the selection, Quick Create and a
  // pending removal away. A note or a name being typed ends on its blur.
  const [layoutWas, setLayoutWas] = useState(layout)
  if (layoutWas !== layout) {
    setLayoutWas(layout)
    setPanelOpen(layout === "full")
    if ((layout === "view") !== (layoutWas === "view")) {
      setMinimap(layout !== "view")
    }
    if (layout === "view") {
      setTool("select")
      setSelected(new Set())
      setSelectedLines(new Set())
      setQuick(null)
      setRemoving(null)
      // A notice's Undo would change the canvas or a task.
      setNotice(null)
    }
  }
  /** The alignment guides of the drag under way (#225). */
  const [guides, setGuides] = useState<readonly Guide[]>([])
  /** Alt is held: a drag does not snap (spec 6.2). */
  const altHeld = useRef(false)
  const paneRef = useRef<HTMLDivElement>(null)
  // Into the view, a note, a text, a shape or a section name being typed
  // ends as a blur ends it, what was typed kept: a turned phone blurs
  // nothing by itself. This runs as the window crosses 768 px, before the
  // view is drawn without the field (see elementData).
  useEffect(
    () =>
      onViewStart(() => {
        const focus = document.activeElement
        if (
          focus instanceof HTMLElement &&
          paneRef.current?.contains(focus) &&
          isTyping(focus)
        ) {
          focus.blur()
        }
      }),
    []
  )
  const [initialViewport] = useState(() => readViewport(canvasId))

  const tasksById = useTasksById(detail, board.data)
  const projectById = useMemo(
    () => new Map((projects.data ?? []).map((p) => [p.id, p])),
    [projects.data]
  )
  const items = useMemo(
    () =>
      // A project section shows its project's name, and an archived
      // project's takes no task card (spec 6.5).
      asShown(
        itemsOf(detail.items, saved.overlay).filter(
          (i) => i.kind !== "task" || tasksById.has(i.taskId)
        ),
        projectById
      ),
    [detail.items, saved.overlay, tasksById, projectById]
  )
  // With no remembered view, a canvas opened with items fits them on screen
  // once they show (task cards come with the board). One opened empty keeps
  // its view: React Flow fits whenever fitView turns true, which would pull
  // the view to the first item drawn. Once true it stays true, so deleting
  // everything and drawing again fits nothing either.
  const [fitOnOpen] = useState(
    () => initialViewport === null && detail.items.length > 0
  )
  const [itemsShown, setItemsShown] = useState(false)
  if (!itemsShown && items.length > 0) setItemsShown(true)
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
  const lines = useMemo(
    () =>
      connectorsOf(
        detail.items,
        detail.connectors,
        saved.connectors,
        new Set(items.map((i) => i.clientId))
      ),
    [detail.items, detail.connectors, saved.connectors, items]
  )
  // What each section holds, counted once per change of the items, not on
  // every pointer move of a drag.
  const counts = useMemo(
    () =>
      new Map(
        sections.map((s) => [s.clientId, descendants(items, s.clientId).length])
      ),
    [items, sections]
  )
  // The items as they lie: a card is as high as its title makes it, a
  // note or a text as big as its words.
  const laid = useMemo(
    () =>
      items.map((i) => {
        const size = measured[i.clientId]
        if (!size) return i
        if (i.kind === "task") return { ...i, height: size.height }
        if (isElement(i)) return { ...i, ...size }
        return i
      }),
    [items, measured]
  )
  const onCanvas = useMemo(() => new Set(cards.map((c) => c.taskId)), [cards])
  const projectsOnCanvas = useMemo(
    () =>
      new Set(
        sections.flatMap((s) => (s.projectId !== null ? [s.projectId] : []))
      ),
    [sections]
  )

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
    [itemById, items, saver, deselect, setAnnouncement]
  )

  /** Edits a section's name; a project section's name is its project's. */
  const editName = useCallback(
    (clientId: string) => {
      const section = itemById.get(clientId)
      if (isSection(section) && section.projectId === null) {
        setRenaming(clientId)
      }
    },
    [itemById]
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
    [itemById, saver, setAnnouncement]
  )

  /**
   * The end of editing a note, a text or a shape: its new words (null:
   * unchanged). A text left empty goes; an empty note stays, as a sticker
   * to fill later, and so does a shape, which is drawn without words too.
   */
  const finishEdit = useCallback(
    (clientId: string, text: string | null) => {
      setEditing((now) => (now === clientId ? null : now))
      const item = itemById.get(clientId)
      if (!isWritable(item)) return
      const words = text ?? item.data.text
      if (item.kind === "text" && words.trim() === "") {
        saver.change((o) => removeItems(o, [clientId]))
        setSelected((s) =>
          s.has(clientId) ? new Set([...s].filter((id) => id !== clientId)) : s
        )
        setAnnouncement("Removed the empty text.")
        return
      }
      // Its size is already followed: edit() and placeElement mark it.
      if (text === null) return
      saver.change((o) =>
        changeItems(o, [{ clientId, fields: { data: { ...item.data, text } } }])
      )
    },
    [itemById, saver, setAnnouncement]
  )

  // Each note's and text's data, made again only when the items or the
  // edited one change, not on every pointer move of a drag: the same data
  // lets memo(NoteCardNode) skip the items that did not change.
  const elementData = useMemo(() => {
    const byId = new Map<
      string,
      | NoteNode["data"]
      | TextNode["data"]
      | ShapeNode["data"]
      | DrawingNode["data"]
    >()
    for (const item of items) {
      // The view edits nothing (#227), even an edit left open.
      const editingIt = !viewOnly && editing === item.clientId
      if (item.kind === "note") {
        byId.set(item.clientId, {
          text: item.data.text,
          color: item.data.color,
          editing: editingIt,
          onDone: finishEdit,
        })
      } else if (item.kind === "text") {
        byId.set(item.clientId, {
          text: item.data.text,
          size: item.data.size,
          bold: item.data.bold,
          color: item.data.color,
          editing: editingIt,
          onDone: finishEdit,
        })
      } else if (item.kind === "shape") {
        byId.set(item.clientId, {
          text: item.data.text,
          shape: item.data.shape,
          fill: item.data.fill,
          border: item.data.border,
          editing: editingIt,
          onDone: finishEdit,
        })
      } else if (item.kind === "drawing") {
        byId.set(item.clientId, {
          points: item.data.points,
          size: item.data.size,
          color: item.data.color,
          erasing: erasing.has(item.clientId),
        })
      }
    }
    return byId
  }, [items, editing, finishEdit, erasing, viewOnly])

  // How each project's section looks, one object per project until the
  // projects change, so keepSame keeps the section nodes during a drag.
  const sectionLooks = useMemo(
    () =>
      new Map(
        [...projectById.values()].map((p) => [
          p.id,
          { color: p.color, archived: p.status === "archived" },
        ])
      ),
    [projectById]
  )
  // The far view of a big canvas (#385): what is not in a collapsed
  // section, at the size React Flow measured, in the nodes' colours.
  const farLayer = items.length >= FAR_LAYER_ITEMS
  const farItems = useMemo(
    () => (farLayer ? items.filter((i) => !hidden.has(i.clientId)) : []),
    [farLayer, items, hidden]
  )
  const farLines = useMemo<FarLine[]>(
    () =>
      farLayer
        ? lines.map((l) => ({
            source: l.source,
            target: l.target,
            color: l.data.color,
          }))
        : [],
    [farLayer, lines]
  )
  const farLooks = useMemo<FarLooks>(
    () => ({
      sizeOf: (item) =>
        item.kind === "section"
          ? {
              width: item.width,
              height: item.data.collapsed ? SECTION_HEADER : item.height,
            }
          : item.kind === "shape" || item.kind === "drawing"
            ? { width: item.width, height: item.height }
            : (measured[item.clientId] ?? {
                width: item.width,
                height: item.height,
              }),
      projectColor: (id) =>
        id === null ? null : (projectById.get(id)?.color ?? null),
      card: (taskId) => {
        const task = tasksById.get(taskId)
        return task
          ? { projectId: task.project_id ?? null, status: task.status }
          : null
      },
      archived: (id) => sectionLooks.get(id)?.archived ?? false,
    }),
    [measured, projectById, tasksById, sectionLooks]
  )
  // While the view moves far out, the pane says data-far and
  // canvas-editor.css shows the far view in place of the nodes; at the end
  // of the move the nodes are back. The attribute, set and taken off here,
  // shows and hides them; the `frozen` state below only keeps the page's
  // nodes as they are meanwhile.
  const far = useRef(false)
  // While the far view shows on a canvas React Flow culls (over
  // KEEP_ALL_ITEMS_UP_TO), the nodes in the page stay as they are: React
  // Flow gets only those (flowNodes) and the culling is off, so a pan takes
  // no node out and puts none in (with 2000 items it did hundreds on every
  // frame).
  // null: not moving far out, or nothing to keep.
  const [frozen, setFrozen] = useState<ReadonlySet<string> | null>(null)
  const cullsNow = useRef(true)
  const culledNow = culls(culling, items.length)
  useEffect(() => {
    cullsNow.current = culledNow
  }, [culledNow])
  // Each end of a far move, counted: the nodes show again only once React
  // Flow has the ones it culled back in the page (a frame after `frozen`
  // is gone), not with only those of the move's start and gaps between.
  const [farEnds, setFarEnds] = useState(0)
  const showFar = useCallback((on: boolean, now = false) => {
    if (far.current === on) return
    far.current = on
    const pane = paneRef.current
    if (on) {
      pane?.setAttribute("data-far", "")
      if (!cullsNow.current) return
      const shown = new Set<string>()
      for (const node of pane?.querySelectorAll<HTMLElement>(
        ".react-flow__node[data-id]"
      ) ?? []) {
        shown.add(node.dataset.id!)
      }
      startTransition(() => setFrozen(shown))
    } else if (now) {
      // A focus can't wait: the nodes now, a node not in the page yet
      // comes in with the next render.
      pane?.removeAttribute("data-far")
      setFrozen(null)
    } else {
      startTransition(() => {
        setFrozen(null)
        setFarEnds((n) => n + 1)
      })
    }
  }, [])
  useEffect(() => {
    if (farEnds === 0) return
    let second = 0
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (!far.current) paneRef.current?.removeAttribute("data-far")
      })
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [farEnds])
  // How many steps the move has taken since it started. A jump (the arrow
  // keys, the zoom buttons, Fit, Tab to an item off screen, the opening's
  // fit, the pan along the edge while dragging) is one step: hiding the
  // nodes and showing them again would cost it more than drawing them
  // (about 30 + 200 ms at 4x CPU with 2000 items), so only a move that
  // goes on (the wheel, a drag of the pane, a pinch, an animation) shows
  // the far view.
  const moveSteps = useRef(0)
  // The nodes come back a little after a move ends, not at once: React
  // Flow ends a wheel's move when no wheel event came for 150 ms, which a
  // slow frame alone can cause, and every end and new start of the far view
  // is a long frame of its own (2000 items: up to 1.5 s at 4x CPU), so it
  // went off and on again in the middle of one pan.
  const farEnd = useRef(0)
  const endFarSoon = () => {
    window.clearTimeout(farEnd.current)
    farEnd.current = window.setTimeout(() => {
      if (!viewMoving.current) showFar(false)
    }, FAR_END_DELAY)
  }
  useEffect(() => () => window.clearTimeout(farEnd.current), [])
  const followFar = (zoom: number) => {
    window.clearTimeout(farEnd.current)
    moveSteps.current += 1
    if (!farLayer) return showFar(false)
    if (!far.current) {
      if (moveSteps.current < 2) return
      // A hidden node would lose the keyboard's focus (a card tabbed to, a
      // note being written): the nodes stay while one of them has it.
      if (document.activeElement?.closest(".react-flow__nodes")) return
    }
    showFar(farWhileMoving(zoom, far.current))
  }
  // Lives as long as the editor; keepSame keeps it up to date.
  const [nodeCache] = useState(() => new Map<string, CanvasNode>())
  const nodes = useMemo<CanvasNode[]>(() => {
    const placed = (item: Item) => {
      const now = live[item.clientId]
      return {
        id: item.clientId,
        position: { x: now?.x ?? item.x, y: now?.y ?? item.y },
        measured: measured[item.clientId],
        // Nothing is selected in the view without editing: a selection
        // brings handles to resize and connect.
        selected: !viewOnly && selected.has(item.clientId),
        hidden: hidden.has(item.clientId),
        ariaRole: "group" as const,
      }
    }
    // A section is drawn before what it holds, the outer ones first.
    const sectionNodes = sections
      .toSorted((a, b) => Number(a.parent !== null) - Number(b.parent !== null))
      .map((section): SectionNode => {
        const project =
          section.projectId !== null
            ? projectById.get(section.projectId)
            : undefined
        const name = project?.name ?? section.data.name
        return {
          ...placed(section),
          type: "section",
          width: live[section.clientId]?.width ?? section.width,
          height: section.data.collapsed
            ? SECTION_HEADER
            : (live[section.clientId]?.height ?? section.height),
          zIndex: section.parent === null ? SECTION_LAYER : INNER_SECTION_LAYER,
          ariaLabel: `${project ? "Project section" : "Section"}: ${name}`,
          data: {
            name,
            collapsed: section.data.collapsed,
            count: counts.get(section.clientId) ?? 0,
            target: target === section.clientId,
            targetLabel: target === section.clientId ? targetLabel : undefined,
            project: project ? sectionLooks.get(project.id) : undefined,
            isProject: section.projectId !== null,
            editing: renaming === section.clientId,
            onEdit: editName,
            onRename: renameSection,
            onToggle: toggleSection,
            viewOnly,
          },
        }
      })
    const cardNodes = cards.flatMap((card): TaskNode[] => {
      const shared = dataByTask.get(card.taskId)
      if (!shared) return []
      const other = otherProjectSection(
        card,
        itemById,
        shared.task,
        projectById
      )
      const data = other
        ? {
            ...shared,
            // The view without editing says so, with nothing to press.
            elsewhere: {
              project: other,
              onMoveBack:
                other.status === "active" && !viewOnly
                  ? () => cardActions.current?.moveBack(card, other)
                  : undefined,
              onTakeOut: viewOnly
                ? undefined
                : () => cardActions.current?.takeOut(card),
            },
          }
        : shared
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
    const elementNodes = items.flatMap(
      (item): (NoteNode | TextNode | ShapeNode | DrawingNode)[] => {
        if (item.kind === "note") {
          return [
            {
              ...placed(item),
              type: "note",
              zIndex: item.z,
              ariaLabel: item.data.text.trim()
                ? `Note: ${firstLine(item.data.text)}`
                : "Empty note",
              data: elementData.get(item.clientId) as NoteNode["data"],
            },
          ]
        }
        if (item.kind === "text") {
          return [
            {
              ...placed(item),
              type: "text",
              zIndex: item.z,
              ariaLabel: `Text: ${firstLine(item.data.text) || "empty"}`,
              data: elementData.get(item.clientId) as TextNode["data"],
            },
          ]
        }
        if (item.kind === "shape") {
          const title = shapeTitle(item.data.shape)
          return [
            {
              ...placed(item),
              type: "shape",
              width: live[item.clientId]?.width ?? item.width,
              height: live[item.clientId]?.height ?? item.height,
              zIndex: item.z,
              ariaLabel: item.data.text.trim()
                ? `${title}: ${firstLine(item.data.text)}`
                : title,
              data: elementData.get(item.clientId) as ShapeNode["data"],
            },
          ]
        }
        if (item.kind === "drawing") {
          return [
            {
              ...placed(item),
              type: "drawing",
              width: item.width,
              height: item.height,
              zIndex: item.z,
              ariaLabel: `Drawing, ${sizeName(item.data.size)}`,
              data: elementData.get(item.clientId) as DrawingNode["data"],
            },
          ]
        }
        return []
      }
    )
    // The objects of last draw for the nodes that did not change (#228):
    // React Flow then draws again only the moved ones.
    return keepSame(nodeCache, [...sectionNodes, ...cardNodes, ...elementNodes])
  }, [
    nodeCache,
    sectionLooks,
    items,
    elementData,
    counts,
    sections,
    cards,
    dataByTask,
    live,
    measured,
    selected,
    hidden,
    target,
    targetLabel,
    renaming,
    renameSection,
    toggleSection,
    editName,
    projectById,
    itemById,
    viewOnly,
  ])

  /** What an item is called in a line's name and in "Connect to…". */
  const nameOf = useCallback(
    (item: Item | undefined) => {
      if (item === undefined) return "an item"
      switch (item.kind) {
        case "task":
          return `“${tasksById.get(item.taskId)?.title ?? "card"}”`
        case "section":
          return `the section “${item.data.name}”`
        case "note":
          return item.data.text.trim()
            ? `the note “${firstLine(item.data.text)}”`
            : "an empty note"
        case "text":
          return item.data.text.trim()
            ? `the text “${firstLine(item.data.text)}”`
            : "an empty text"
        case "shape":
          return item.data.text.trim()
            ? `the ${shapeName(item.data.shape)} “${firstLine(item.data.text)}”`
            : aShape(item.data.shape)
        case "drawing":
          return "a drawing"
      }
    },
    [tasksById]
  )

  // The items as they lie, by client_id: a line's ends go by the cards'
  // shown heights, not the saved ones.
  const laidById = useMemo(
    () => new Map(laid.map((i) => [i.clientId, i])),
    [laid]
  )
  // The sides each line meets its items on (#410), as they lie now: with
  // a dragged or resized item where the pointer has it, so the line moves
  // to the side that faces the other item while it is dragged, without a
  // hook or a loop under either of them. As one string, "right left" per
  // line, so the edges below are made again only when a side changes, not
  // on every move of the pointer.
  const lineSides = useMemo(() => {
    const rectOf = (clientId: string) => {
      const item = laidById.get(clientId)!
      return shownRect({ ...item, ...live[clientId] } as Item)
    }
    return lines
      .map((line) => {
        const sides = connectorSides(rectOf(line.source), rectOf(line.target), {
          source: line.data.source_side ?? null,
          target: line.data.target_side ?? null,
        })
        return `${sides.source} ${sides.target}`
      })
      .join("|")
  }, [lines, laidById, live])
  const edges = useMemo<ConnectorEdge[]>(() => {
    const sides = lineSides.split("|")
    return lines.map((line, i) => {
      const source = itemById.get(line.source)!
      const target = itemById.get(line.target)!
      const [sourceSide, targetSide] = sides[i].split(" ") as [Side, Side]
      return {
        id: line.clientId,
        type: "connector",
        source: line.source,
        target: line.target,
        sourceHandle: sourceSide,
        targetHandle: targetSide,
        selected: !viewOnly && selectedLines.has(line.clientId),
        hidden: hidden.has(line.source) || hidden.has(line.target),
        ariaLabel: `Line from ${nameOf(source)} to ${nameOf(target)}${line.data.label ? `: ${line.data.label}` : ""}`,
        data: { line: line.data },
      }
    })
  }, [lines, lineSides, itemById, selectedLines, hidden, nameOf, viewOnly])

  // While a far move keeps the page's nodes (`frozen`), React Flow gets
  // only those and their lines: the others would each still be a
  // component of its own, mounted and asked about the view on every frame.
  // The far view and the minimap draw them all meanwhile.
  const flowNodes = useMemo(
    () => (frozen ? nodes.filter((n) => frozen.has(n.id)) : nodes),
    [nodes, frozen]
  )
  const flowEdges = useMemo(
    () =>
      frozen
        ? edges.filter((e) => frozen.has(e.source) && frozen.has(e.target))
        : edges,
    [edges, frozen]
  )

  // The canvas as a list (#226, spec 6.10): the Outline, and the order Tab
  // goes in. Both from the items as saved, so a drag does not redo them.
  const outline = useMemo(() => outlineOf(items), [items])
  /** The lines by where their first item is read, then their second. */
  const lineList = useMemo(() => {
    const at = new Map(flatOrder(outline, new Set()).map((id, i) => [id, i]))
    const place = (id: string) => at.get(id) ?? Number.MAX_SAFE_INTEGER
    return edges
      .toSorted(
        (a, b) =>
          place(a.source) - place(b.source) || place(a.target) - place(b.target)
      )
      .map((edge) => ({
        clientId: edge.id,
        // "Line" is the Outline's kind: the name says from what to what.
        name: (edge.ariaLabel ?? "Line").replace(/^Line from /, ""),
        hidden: edge.hidden === true,
      }))
  }, [outline, edges])
  const tabOrder = useMemo(
    () => [
      ...flatOrder(outline, hidden),
      ...lineList.filter((l) => !l.hidden).map((l) => l.clientId),
    ],
    [outline, hidden, lineList]
  )
  // The Tasks panel's callbacks stay the same too (#228): the panel lists
  // every task not on the canvas, hundreds of rows, and drawing them again on
  // every pointer move made a drag slow.
  const panelActions = useRef<{
    add(task: Task): void
    addProject(project: Project): void
  }>(null)
  const addFromPanel = useCallback(
    (task: Task) => panelActions.current?.add(task),
    []
  )
  const addProjectFromPanel = useCallback(
    (project: Project) => panelActions.current?.addProject(project),
    []
  )
  // The Outline's callbacks stay the same from one draw to the next, so the
  // memoised panel does not draw again on every pointer move of a drag.
  const goToRef = useRef<(clientId: string) => void>(null)
  const goToLatest = useCallback(
    (clientId: string) => goToRef.current?.(clientId),
    []
  )
  const closeOutline = useCallback(() => {
    setOutlineOpen(false)
    outlineButton.current?.focus()
  }, [])
  /** How the Outline names an item. */
  const outlineName = useCallback(
    (item: Item): OutlineName => {
      switch (item.kind) {
        case "task": {
          const task = tasksById.get(item.taskId)
          return {
            kind: "Task",
            text: task?.title ?? "Card",
            detail: task ? STATUS_LABELS[task.status] : undefined,
          }
        }
        case "section": {
          const project =
            item.projectId !== null
              ? projectById.get(item.projectId)
              : undefined
          return {
            kind: item.projectId !== null ? "Project section" : "Section",
            text: project?.name ?? item.data.name,
            detail: item.data.collapsed ? "Collapsed" : undefined,
          }
        }
        case "note":
          return { kind: "Note", text: firstLine(item.data.text) || "Empty" }
        case "text":
          return { kind: "Text", text: firstLine(item.data.text) || "Empty" }
        case "shape":
          return {
            kind: shapeTitle(item.data.shape),
            text: firstLine(item.data.text) || "Empty",
          }
        case "drawing":
          return {
            kind: "Drawing",
            text: `${sizeName(item.data.size)} stroke`.replace(/^./, (c) =>
              c.toUpperCase()
            ),
          }
      }
    },
    [tasksById, projectById]
  )

  function onEdgesChange(changes: EdgeChange<ConnectorEdge>[]) {
    const next: Record<string, boolean> = {}
    for (const change of changes) {
      if (change.type === "select") next[change.id] = change.selected
    }
    if (Object.keys(next).length === 0) return
    setSelectedLines((s) => {
      const set = new Set(s)
      for (const [id, on] of Object.entries(next)) {
        if (on) set.add(id)
        else set.delete(id)
      }
      return set
    })
  }

  /** A new line from one item to another, selected so its bar shows. */
  function connect(
    source: string,
    target: string,
    sides: { source?: Side; target?: Side } = {}
  ) {
    const from = itemById.get(source)
    const to = itemById.get(target)
    if (!from || !to || source === target) return
    const clientId = crypto.randomUUID()
    saver.changeConnectors((o) =>
      addConnector(o, {
        clientId,
        source,
        target,
        // A side only where the user picked a handle: otherwise each end
        // meets the side that faces the other item, wherever they move.
        data: {
          source_side: sides.source ?? null,
          target_side: sides.target ?? null,
        },
      })
    )
    setSelected(new Set())
    setSelectedLines(new Set([clientId]))
    setAnnouncement(`Connected ${nameOf(from)} to ${nameOf(to)}.`)
  }

  /** The item under a point of the screen, for the Connector tool. */
  function itemAt(point: { x: number; y: number }) {
    return itemUnder(laid, hidden, flow.screenToFlowPosition(point))?.clientId
  }

  /** A drag from an item's handle: to another handle or anywhere on an item. */
  const onConnectEnd: OnConnectEnd = (event, state) => {
    const source = state.fromNode?.id
    if (source === undefined) return
    const point = "changedTouches" in event ? event.changedTouches[0] : event
    const target =
      state.toNode?.id ?? itemAt({ x: point.clientX, y: point.clientY })
    if (target === undefined || target === source) return
    connect(source, target, {
      source: (state.fromHandle?.id as Side | null) ?? undefined,
      target: state.toNode
        ? ((state.toHandle?.id as Side | null) ?? undefined)
        : undefined,
    })
  }

  function changeLine(clientId: string, data: ConnectorData) {
    saver.changeConnectors((o) => changeConnector(o, clientId, data))
  }

  function removeLines(ids: string[]) {
    if (ids.length === 0) return
    saver.changeConnectors((o) => removeConnectors(o, ids))
    setSelectedLines((s) => new Set([...s].filter((id) => !ids.includes(id))))
    setAnnouncement(
      ids.length === 1 ? "Removed the line." : `Removed ${ids.length} lines.`
    )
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
          if (isSection(item) || isShape(item)) {
            const size = resizedTo(item.kind, change.dimensions)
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
      const places = withContents(laid, snapped(dragging))
      for (const [id, at] of places) nextLive[id] = at
      // The first dragged item's landing only: this runs on every move.
      const [landing] = landings(laid, places, { first: true })
      const lands =
        landing && landing.section !== itemById.get(landing.clientId)?.parent
      setTarget(lands ? landing.section : null)
      const [move] = lands
        ? projectMoves([landing], itemById, tasksById, projectById)
        : []
      setTargetLabel(move ? `Move to ${move.to.name}` : undefined)
    }
    if (dropped.size > 0) {
      const places = withContents(laid, snapped(dropped, true))
      for (const [id, at] of places) {
        moved.set(id, { ...moved.get(id), ...at })
        nextLive[id] = null
      }
      const landed = landings(laid, places)
      for (const { clientId, section } of landed) {
        if (section !== itemById.get(clientId)?.parent) {
          moved.set(clientId, { ...moved.get(clientId), parent: section })
        }
      }
      const moves = projectMoves(landed, itemById, tasksById, projectById)
      void moveTasks(moves, beforeOf(moves))
      setTarget(null)
      setTargetLabel(undefined)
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
   * The dragged items' places, moved so they line up with the items
   * around them (spec 6.2), unless Alt is held; the guides show what they
   * line up with while dragging, and go on the drop.
   */
  function snapped(
    positions: Map<string, { x: number; y: number }>,
    dropped = false
  ): Map<string, { x: number; y: number }> {
    const byId = new Map(laid.map((i) => [i.clientId, i]))
    const rects = [...positions].flatMap(([id, at]) => {
      const item = byId.get(id)
      return item ? [{ ...shownRect(item), x: at.x, y: at.y }] : []
    })
    if (altHeld.current || rects.length === 0) {
      setGuides([])
      return positions
    }
    const skip = new Set(positions.keys())
    for (const id of positions.keys()) {
      if (isSection(byId.get(id))) {
        for (const inside of descendants(laid, id)) skip.add(inside)
      }
    }
    const others = laid
      .filter((i) => !skip.has(i.clientId) && !hidden.has(i.clientId))
      .map(shownRect)
    const snap = snapTo(frameOf(rects), others, SNAP_DISTANCE / flow.getZoom())
    setGuides(dropped ? [] : snap.guides)
    if (snap.dx === 0 && snap.dy === 0) return positions
    return new Map(
      [...positions].map(([id, at]) => [
        id,
        { x: at.x + snap.dx, y: at.y + snap.dy },
      ])
    )
  }

  /**
   * The items as they are now, with every change made so far, shown as the
   * editor shows them (asShown: an archived project's section is closed):
   * the moves' answers and Undo come after later renders, so the items of
   * the render that started them may be out of date.
   */
  function itemsNow(): Map<string, Item> {
    const { serverItems, projectById: projects } = latest.current!
    return new Map(
      asShown(itemsOf(serverItems, saver.getSnapshot().overlay), projects).map(
        (i) => [i.clientId, i]
      )
    )
  }

  /** Where the moved cards lie now, to put them back. */
  function beforeOf(moves: readonly ProjectMove[]): Map<string, Before> {
    return new Map(
      moves.map((m) => {
        const card = itemById.get(m.clientId)
        return [
          m.clientId,
          card ? { x: card.x, y: card.y, parent: card.parent } : null,
        ]
      })
    )
  }

  /**
   * Puts the moves' cards back where they lay (one that was not on the
   * canvas goes), each only if it still lies in the section it was put in:
   * a card moved on since stays where the user put it.
   */
  function putBack(moves: readonly ProjectMove[], before: Map<string, Before>) {
    const now = itemsNow()
    const still = moves
      .filter((m) => now.get(m.clientId)?.parent === m.section)
      .map((m) => m.clientId)
    const back = still.flatMap((id) => {
      const at = before.get(id)
      return at ? [{ clientId: id, fields: at }] : []
    })
    const gone = still.filter((id) => before.get(id) === null)
    if (back.length === 0 && gone.length === 0) return
    // Not a canvas action of the user's but the move's (spec 6.8), and Undo
    // must not put these cards in the project sections again.
    history.untracked(
      () => saver.change((o) => removeItems(changeItems(o, back), gone)),
      { items: still }
    )
  }

  /**
   * Moves the tasks of cards dropped in project sections to those projects
   * (spec 6.5). A move that fails puts its card back; those done get a
   * notice with Undo.
   */
  async function moveTasks(
    moves: readonly ProjectMove[],
    before: Map<string, Before>
  ) {
    if (moves.length === 0) return
    const results = await Promise.allSettled(
      moves.map((m) =>
        changeProject.mutateAsync({ taskId: m.taskId, projectId: m.to.id })
      )
    )
    const done = moves.filter((_, i) => results[i].status === "fulfilled")
    const failed = moves.flatMap((m, i) => {
      const r = results[i]
      return r.status === "rejected" ? [{ move: m, error: r.reason }] : []
    })
    if (failed.length > 0) {
      putBack(
        failed.map((f) => f.move),
        before
      )
      const [first] = failed
      setProblem(
        failed.length === 1
          ? `Could not move “${first.move.title}” to ${first.move.to.name}: ${describeError(first.error)} The card is back where it was.`
          : `Could not move ${failed.length} tasks: ${describeError(first.error)} Their cards are back where they were.`
      )
    }
    if (done.length === 0) return
    const text = `Moved ${whatMoved(done)} to ${whereTo(done)}.`
    setAnnouncement(text)
    setNotice({
      text,
      action: { label: "Undo", run: () => void undoMoves(done, before) },
    })
  }

  /**
   * Undo of moveTasks: each task back in its previous project (none
   * included), and its card back where it lay if it is still in the
   * section it was dropped in. A task moved to another project since (in
   * Tasks, say) is left alone, and so is its card. A previous project
   * archived meanwhile answers 409: the task and the card stay where they
   * are.
   */
  async function undoMoves(
    allMoves: readonly ProjectMove[],
    before: Map<string, Before>
  ) {
    setNotice(null)
    const tasks = latest.current!.tasksById
    const moves = allMoves.filter(
      (m) => tasks.get(m.taskId)?.project_id === m.to.id
    )
    const changed = allMoves.filter((m) => !moves.includes(m))
    if (changed.length > 0) {
      setProblem(
        changed.length === 1
          ? `“${changed[0].title}” was moved to another project since, so Undo leaves it there.`
          : `${changed.length} tasks were moved to other projects since, so Undo leaves them there.`
      )
    }
    const results = await Promise.allSettled(
      moves.map((m) =>
        changeProject.mutateAsync({ taskId: m.taskId, projectId: m.from })
      )
    )
    const undone = moves.filter((_, i) => results[i].status === "fulfilled")
    putBack(undone, before)
    const failed = moves.flatMap((m, i) => {
      const r = results[i]
      return r.status === "rejected" ? [{ move: m, error: r.reason }] : []
    })
    if (failed.length > 0) {
      const [{ move, error }] = failed
      const from = move.from !== null ? projectById.get(move.from) : undefined
      setProblem(
        error instanceof ApiError && error.status === 409
          ? `“${from?.name ?? "The previous project"}” is archived, so “${move.title}” stays in ${move.to.name}.`
          : `Could not undo the move of “${move.title}”: ${describeError(error)}`
      )
    }
    if (undone.length > 0) {
      setAnnouncement(
        `Moved ${whatMoved(undone)} back to ${undone.length === 1 ? "its" : "their"} previous project.`
      )
    }
  }

  /** "Move task back": the task of a card in another project goes to the section's. */
  function onMoveBack(card: Card, project: Project) {
    const task = tasksById.get(card.taskId)
    if (!task) return
    void moveTasks(
      [
        {
          clientId: card.clientId,
          taskId: task.id,
          title: task.title,
          from: task.project_id ?? null,
          to: project,
          section: card.parent!,
        },
      ],
      new Map([[card.clientId, { x: card.x, y: card.y, parent: card.parent }]])
    )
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
    // The focus on a node that goes stays on the canvas, so its keys (Ctrl+Z
    // to bring it back) still work.
    const pane = paneRef.current
    if (pane && pane.contains(document.activeElement)) {
      pane.focus({ preventScroll: true })
    }
    saver.change((o) => removeItems(changeItems(o, changes), all))
    // Their lines go too: a new one is forgotten, a saved one's delete goes
    // with the items' (the server's cascade has already taken it then).
    const attached = attachedTo(lines, gone)
    saver.changeConnectors((o) => removeConnectors(o, attached))
    setSelectedLines((s) =>
      attached.some((id) => s.has(id))
        ? new Set([...s].filter((id) => !attached.includes(id)))
        : s
    )
    deselect(all)
    const list = all.flatMap((id) => itemById.get(id) ?? [])
    const named = list.filter(isSection)
    const kept = mode === "only" && changes.length > 0
    if (editing !== null && gone.has(editing)) setEditing(null)
    if (list.length === 1 && !isSection(list[0]) && list[0].kind !== "task") {
      setAnnouncement(`Removed ${nameOf(list[0])} from the canvas.`)
    } else if (named.length === 0 && list.every((i) => i.kind === "task")) {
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
    // Measured sizes where known: a card's height follows its title, a
    // note's or a text's size its words. Sections hold items, so they do
    // not count.
    const rects = laid.filter((i) => !isSection(i))
    const size = { width: CARD_WIDTH, height: CARD_HEIGHT }
    const spot = freeSpot(rects, point, size)
    const z = topLayer(items)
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
    // A task dropped in a project section moves to its project; if that
    // fails, or is undone, the card leaves the canvas again.
    const moves = projectMoves(
      [{ clientId, section: parent }],
      new Map(itemById).set(clientId, card),
      tasksById,
      projectById
    )
    void moveTasks(moves, new Map([[clientId, null]]))
  }

  /**
   * A section of `project` with its middle at a point, at a free place
   * among the items that lie in no section; then the notice offers its
   * open tasks not on the canvas yet.
   */
  function addProjectSection(
    project: Project,
    point: { x: number; y: number }
  ) {
    setTool("select")
    const size = { width: SECTION_WIDTH, height: SECTION_HEIGHT }
    const spot = freeSpot(
      laid.filter((i) => i.parent === null).map(shownRect),
      point,
      size
    )
    const clientId = crypto.randomUUID()
    const section: Section = {
      kind: "section",
      clientId,
      id: null,
      parent: null,
      ...spot,
      ...size,
      z: 0,
      data: { name: project.name, collapsed: false },
      projectId: project.id,
    }
    saver.change((o) => addSection(o, section))
    setSelected(new Set([clientId]))
    const open = openTasksOf(board.data ?? [], project.id, onCanvas)
    const text = `Added a section of the project ${project.name}.`
    setAnnouncement(text)
    setNotice(
      open.length > 0
        ? {
            text,
            action: {
              label:
                open.length === 1
                  ? "Add 1 open task"
                  : `Add ${open.length} open tasks`,
              run: () => addOpenTasks(section, project),
            },
          }
        : { text: `${text} It has no open tasks off the canvas.` }
    )
  }

  /** "Add N open tasks": the project's open tasks not on the canvas, in a grid in its section. */
  function addOpenTasks(section: Section, project: Project) {
    setNotice(null)
    // Pressed later than the section was made: the canvas as it is now.
    const now = itemsNow()
    const current = now.get(section.clientId)
    if (current?.kind !== "section") {
      setProblem(
        `The section of ${project.name} is no longer on the canvas, so no tasks were added.`
      )
      return
    }
    const { board: tasks, measured: heights } = latest.current!
    const nowCards = [...now.values()].filter((i) => i.kind === "task")
    const open = openTasksOf(
      tasks,
      project.id,
      new Set(nowCards.map((c) => c.taskId))
    )
    if (open.length === 0) {
      setAnnouncement(`Every open task of ${project.name} is on the canvas.`)
      return
    }
    const laidNow = [...now.values()].map((i) =>
      i.kind === "task" && heights[i.clientId]
        ? { ...i, height: heights[i.clientId].height }
        : i
    )
    const { places, grow } = gridIn(laidNow, current, open.length)
    const z = topLayer(now.values())
    saver.change((o) => {
      let next = grow
        ? changeItems(o, [{ clientId: section.clientId, fields: grow }])
        : o
      open.forEach((task, i) => {
        next = addCard(next, {
          clientId: crypto.randomUUID(),
          taskId: task.id,
          parent: section.clientId,
          ...places[i],
          width: CARD_WIDTH,
          height: CARD_HEIGHT,
          z: z + i,
        })
      })
      return next
    })
    setAnnouncement(
      open.length === 1
        ? `Added 1 open task of ${project.name} to its section.`
        : `Added ${open.length} open tasks of ${project.name} to its section.`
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

  /**
   * A new note or text at a canvas point (#222): a note with its middle
   * there, a text starting there; in the section under it, if any, on top
   * of the other items, and open for typing.
   */
  function placeElement(
    kind: "note" | "text",
    point: { x: number; y: number }
  ) {
    setTool("select")
    const size =
      kind === "note"
        ? { width: NOTE_MIN_WIDTH, height: NOTE_MIN_HEIGHT }
        : { width: 160, height: 32 }
    const rect = {
      x: Math.round(kind === "note" ? point.x - size.width / 2 : point.x),
      y: Math.round(point.y - size.height / 2),
      ...size,
    }
    const clientId = crypto.randomUUID()
    const data = kind === "note" ? DEFAULT_NOTE : DEFAULT_TEXT
    const z = topLayer(items)
    const probe: Item =
      kind === "note"
        ? {
            kind,
            clientId,
            id: null,
            parent: null,
            z,
            ...rect,
            data: DEFAULT_NOTE,
          }
        : {
            kind,
            clientId,
            id: null,
            parent: null,
            z,
            ...rect,
            data: DEFAULT_TEXT,
          }
    const parent = dropTarget(laid, probe, rect)
    resized.current.add(clientId)
    // Its size known from the first render: React Flow hides a node it has
    // not measured yet, and a hidden field would not take the focus.
    setMeasured((m) => ({ ...m, [clientId]: size }))
    saver.change((o) =>
      addElement(o, { clientId, kind, parent, data, ...rect, z })
    )
    setSelected(new Set([clientId]))
    setSelectedLines(new Set())
    setEditing(clientId)
    setAnnouncement(
      kind === "note"
        ? "Added a note. Type its text, then press Escape."
        : "Added a text. Type it, then press Escape."
    )
  }

  /**
   * A shape (#223) over `frame` (canvas coordinates), of the kind picked,
   * in the section under it, on top of the other items, and selected.
   */
  function drawShape(frame: Rect) {
    setTool("select")
    const rect = {
      x: Math.round(frame.x),
      y: Math.round(frame.y),
      width: Math.max(SHAPE_MIN_SIZE, Math.round(frame.width)),
      height: Math.max(SHAPE_MIN_SIZE, Math.round(frame.height)),
    }
    const clientId = crypto.randomUUID()
    const data = { ...DEFAULT_SHAPE, shape: shapeKind }
    const z = topLayer(items)
    const probe: Shape = {
      kind: "shape",
      clientId,
      id: null,
      parent: null,
      z,
      ...rect,
      data,
    }
    const parent = dropTarget(laid, probe, rect)
    saver.change((o) =>
      addElement(o, { clientId, kind: "shape", parent, data, ...rect, z })
    )
    setSelected(new Set([clientId]))
    setSelectedLines(new Set())
    const section = parent ? itemById.get(parent) : undefined
    setAnnouncement(
      `Added ${aShape(shapeKind)}${isSection(section) ? ` in the section “${section.data.name}”` : ""}. Press Enter to write in it.`
    )
  }

  /** A shape of the usual size with its middle at a canvas point. */
  function placeShape(point: { x: number; y: number }) {
    drawShape({
      x: point.x - SHAPE_WIDTH / 2,
      y: point.y - SHAPE_HEIGHT / 2,
      width: SHAPE_WIDTH,
      height: SHAPE_HEIGHT,
    })
  }

  /** The Shape tool's drag or click, in screen pixels of the pane. */
  function onDrawShape(
    from: { x: number; y: number },
    to: { x: number; y: number },
    square: boolean
  ) {
    const a = flow.screenToFlowPosition(from)
    const b = flow.screenToFlowPosition(to)
    const small = Math.abs(to.x - from.x) < 8 && Math.abs(to.y - from.y) < 8
    if (small) placeShape(a)
    else drawShape(drawnFrame(a, b, square))
  }

  /**
   * A pen stroke (#224): the pointer's points in screen pixels, turned
   * into canvas coordinates and simplified within half a screen pixel, so
   * a stroke drawn zoomed in keeps its detail. It lies in the section under
   * its middle, on top of the other items; the pen stays on.
   */
  function onStroke(screen: { x: number; y: number }[], straight: boolean) {
    const points = screen.map((p) => flow.screenToFlowPosition(p))
    const stroke = toStroke(points, {
      size: penSize,
      color: penColor,
      epsilon: 0.5 / flow.getZoom(),
      straight,
    })
    const { data, ...rect } = stroke
    const clientId = crypto.randomUUID()
    const z = topLayer(items)
    const probe: Drawing = {
      kind: "drawing",
      clientId,
      id: null,
      parent: null,
      z,
      ...rect,
      data,
    }
    const parent = dropTarget(laid, probe, rect)
    saver.change((o) =>
      addElement(o, { clientId, kind: "drawing", parent, data, ...rect, z })
    )
    const section = parent ? itemById.get(parent) : undefined
    setAnnouncement(
      `Drew a ${sizeName(penSize)} line${isSection(section) ? ` in the section “${section.data.name}”` : ""}.`
    )
  }

  /**
   * The eraser went from one screen point to another: the strokes it
   * touched (shown ones only) are marked, to go once the press ends. Other
   * items are never erased.
   */
  function onErase(from: Point, to: Point) {
    const a = flow.screenToFlowPosition(from)
    const b = flow.screenToFlowPosition(to)
    const radius = ERASER_RADIUS / flow.getZoom()
    const touched = items.filter(
      (item): item is Drawing =>
        item.kind === "drawing" &&
        !hidden.has(item.clientId) &&
        !erasingNow.current.has(item.clientId) &&
        strokeHit(item, a, b, radius)
    )
    if (touched.length === 0) return
    for (const d of touched) erasingNow.current.add(d.clientId)
    setErasing(new Set(erasingNow.current))
  }

  /** The press ended: the strokes touched go, whole, in one change. */
  function finishErasing() {
    const gone = [...erasingNow.current].filter((id) => itemById.has(id))
    erasingNow.current = new Set()
    setErasing(new Set())
    if (gone.length === 0) return
    removeFromCanvas(gone, "contents")
    setAnnouncement(
      gone.length === 1
        ? "Erased a drawing."
        : `Erased ${gone.length} drawings.`
    )
  }

  /** Opens a note's, a text's or a shape's words for editing. */
  function edit(clientId: string) {
    const item = itemById.get(clientId)
    if (!isWritable(item)) return
    // A note or a text grows with its words; a shape keeps its size.
    if (isElement(item)) resized.current.add(clientId)
    setSelected(new Set([clientId]))
    setEditing(clientId)
  }

  /**
   * A note's color, a text's size, bold or color, a shape's kind, fill
   * or border, or a stroke's thickness or color, from the bar.
   */
  function restyle(
    clientId: string,
    data: Note["data"] | Text["data"] | Shape["data"] | Drawing["data"]
  ) {
    if (isElement(itemById.get(clientId))) resized.current.add(clientId)
    saver.change((o) => changeItems(o, [{ clientId, fields: { data } }]))
  }

  /**
   * "Convert to task" (spec 6.4): makes the task (in the project of the
   * active project section the note lies in, as Quick Create does), then
   * in one change the note goes and the task's card takes its place, its
   * section and its lines. A failed POST leaves the note as it was.
   */
  async function convertNote(noteId: string) {
    // Pressed while the note is typed in: leaving the field has just saved
    // its text, so the note is read as it is now.
    const note = itemsNow().get(noteId)
    if (note?.kind !== "note" || converting !== null) return
    const made = noteToTask(note.data.text)
    if (!made) {
      setAnnouncement("The note is empty, so there is no task to make.")
      return
    }
    setEditing(null)
    const under = note.parent ? itemById.get(note.parent) : undefined
    if (isSection(under) && under.projectId !== null && !projects.data) {
      setProblem(
        projects.isError
          ? "The projects could not be loaded, so a note in a project section cannot be converted yet."
          : "The projects are still loading. Try again in a moment."
      )
      return
    }
    const found = sectionProject(under, projectById)
    const project = found?.status === "active" ? found : null
    setConverting(note.clientId)
    let created: Task
    try {
      created = await createTask.mutateAsync({
        title: made.title,
        ...(made.description !== null ? { description: made.description } : {}),
        priority: DEFAULT_PRIORITY,
        ...(project ? { project_id: project.id } : {}),
      })
    } catch (error) {
      // 409: the project was archived since the list loaded.
      if (error instanceof ApiError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: projectOptionsKey })
      }
      setProblem(
        `Could not convert the note: ${describeError(error)} The note stays.`
      )
      return
    } finally {
      setConverting(null)
    }
    // The server has answered: the canvas as it is now. The card goes in
    // the note's section only if a card there gets the same project, so a
    // task's project and its card's section never disagree.
    const now = itemsNow()
    // A note taken off meanwhile (in another tab, say) still leaves its
    // place to the card: the task exists now and belongs on the canvas.
    const at = now.get(note.clientId) ?? note
    const section = at.parent !== null ? now.get(at.parent) : undefined
    const there = sectionProject(section, latest.current!.projectById)
    const same =
      ((there?.status === "active" ? there.id : null) ?? null) ===
      (project?.id ?? null)
    const parent =
      isSection(section) && same && !section.closed ? at.parent : null
    const clientId = crypto.randomUUID()
    const lines = convertedLines(latest.current!.lines, note.clientId, clientId)
    const oldLines = latest.current!.lines.filter((l) =>
      lines.remove.includes(l.clientId)
    )
    // The task is new: the conversion is not in the canvas's history, and
    // the note and its lines leave it. The notice's Undo turns it back.
    history.untracked(
      () => {
        saver.change((o) =>
          addCard(removeItems(o, [note.clientId]), {
            clientId,
            taskId: created.id,
            parent,
            x: at.x,
            y: at.y,
            width: Math.min(
              Math.max(Math.round(at.width), CARD_MIN_WIDTH),
              CARD_MAX_WIDTH
            ),
            height: CARD_HEIGHT,
            z: at.z,
          })
        )
        if (lines.remove.length > 0) {
          saver.changeConnectors((o) => {
            let next = removeConnectors(o, lines.remove)
            for (const line of lines.add) next = addConnector(next, line)
            return next
          })
        }
      },
      { items: [note.clientId], lines: lines.remove }
    )
    setSelected(new Set([clientId]))
    setSelectedLines(new Set())
    const text = project
      ? `Converted the note to the task “${created.title}” in ${project.name}.`
      : `Converted the note to the task “${created.title}”.`
    setAnnouncement(text)
    setNotice({
      text,
      action: {
        label: "Undo",
        run: () =>
          void undoConvert(created, {
            note: { ...at, kind: "note", data: note.data } as Note,
            card: clientId,
            lines: oldLines,
            newLines: lines.add.map((l) => l.clientId),
          }),
      },
    })
  }

  /**
   * Undo of "Convert to task" (#225): deletes the task it made, and the
   * note comes back where the card is, with its lines. A task changed
   * since is left alone, as Undo of Quick Create does.
   */
  async function undoConvert(
    created: Task,
    made: {
      note: Note
      card: string
      lines: readonly Connector[]
      newLines: readonly string[]
    }
  ) {
    setNotice(null)
    const now = latest.current!.tasksById.get(created.id)
    if (now && now.updated_at !== created.updated_at) {
      setProblem(
        `“${created.title}” was changed since, so Undo leaves it. You can delete it from its details.`
      )
      return
    }
    try {
      await deleteTask.mutateAsync(created.id)
    } catch (error) {
      setProblem(`Could not undo “${created.title}”: ${describeError(error)}`)
      return
    }
    // The note back where the card lies now, in its section.
    const card = itemsNow().get(made.card)
    const note: Note = card
      ? { ...made.note, x: card.x, y: card.y, parent: card.parent }
      : made.note
    const server = saver.server()
    // The card's task is gone: no step may bring the card or its lines back.
    history.untracked(
      () => {
        saver.change((o) =>
          restoreItems(removeItems(o, [made.card]), server.items, [note])
        )
        saver.changeConnectors((o) =>
          restoreConnectors(
            removeConnectors(o, made.newLines),
            server.connectors,
            made.lines
          )
        )
      },
      { items: [made.card], lines: made.newLines }
    )
    resized.current.add(note.clientId)
    setSelected(new Set([note.clientId]))
    setAnnouncement(`Deleted “${created.title}” and put the note back.`)
  }

  function middleOfView() {
    const rect = paneRef.current?.getBoundingClientRect()
    return flow.screenToFlowPosition(
      rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : { x: 0, y: 0 }
    )
  }

  /**
   * Opens Quick Create's field with its middle at a canvas point. A field
   * already open moves there with its text; one waiting for the server
   * stays where it is.
   */
  function openQuick(point: { x: number; y: number }) {
    setTool("select")
    if (createTask.isPending) return
    const at = { x: Math.round(point.x), y: Math.round(point.y) }
    // Without the project list a project section gives no project, and the
    // task would be made without one.
    const { parent } = quickPlace(laid, at, projectById)
    const under = parent ? itemById.get(parent) : undefined
    if (isSection(under) && under.projectId !== null && !projects.data) {
      setProblem(
        projects.isError
          ? "The projects could not be loaded, so a task cannot be made in a project section yet."
          : "The projects are still loading. Try again in a moment."
      )
      return
    }
    setQuick(at)
  }

  /** A double click on the empty canvas, a section's inside included. */
  function onPaneDoubleClick(event: MouseEvent) {
    const target = event.target as HTMLElement
    if (!target.classList.contains("react-flow__pane")) return
    openQuick(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
  }

  /**
   * Quick Create's Enter: creates the task, in the project of the project
   * section under the field if any, then its card where the field was.
   * A failed POST rejects, and the field keeps the text and shows why.
   */
  async function submitQuick(title: string) {
    if (!quick) return
    const at = quick
    const { project } = quickPlace(laid, at, projectById)
    let created: Task
    try {
      created = await createTask.mutateAsync({
        title,
        priority: DEFAULT_PRIORITY,
        ...(project ? { project_id: project.id } : {}),
      })
    } catch (error) {
      // 409: the project was archived since the list loaded. With the list
      // reloaded, the field shows no project and Enter makes the task.
      if (error instanceof ApiError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: projectOptionsKey })
      }
      throw error
    }
    // The server has answered: the canvas as it is now.
    const now = [...itemsNow().values()]
    const heights = latest.current!.measured
    const laidNow = now.map((i) =>
      i.kind === "task" && heights[i.clientId]
        ? { ...i, height: heights[i.clientId].height }
        : i
    )
    const { rect, parent } = quickPlaceAfter(
      laidNow,
      at,
      latest.current!.projectById,
      project
    )
    const z = topLayer(now)
    const clientId = crypto.randomUUID()
    // Quick Create changes the tasks, so its card is not in the canvas's
    // history: the notice's Undo takes the task and its card back (6.8).
    history.untracked(() =>
      saver.change((o) =>
        addCard(o, { clientId, taskId: created.id, parent, ...rect, z })
      )
    )
    setQuick(null)
    setSelected(new Set([clientId]))
    // Seen, not only read out: where the task went (spec 6.4).
    const text = project
      ? `Created “${created.title}” in ${project.name}.`
      : `Created “${created.title}”.`
    setAnnouncement(text)
    setNotice({
      text,
      action: { label: "Undo", run: () => void undoCreate(created, clientId) },
    })
    paneRef.current?.focus({ preventScroll: true })
  }

  /**
   * Undo of Quick Create (spec 6.8): deletes the task it made, and its card
   * goes. A task changed since (renamed, its status or details edited, here
   * or elsewhere) is left alone, so Undo never throws away later work.
   */
  async function undoCreate(created: Task, clientId: string) {
    setNotice(null)
    const now = latest.current!.tasksById.get(created.id)
    if (now && now.updated_at !== created.updated_at) {
      setProblem(
        `“${created.title}” was changed since, so Undo leaves it. You can delete it from its details.`
      )
      return
    }
    try {
      await deleteTask.mutateAsync(created.id)
    } catch (error) {
      setProblem(`Could not undo “${created.title}”: ${describeError(error)}`)
      return
    }
    // The server took the task's cards off every canvas; here its card
    // goes at once.
    history.untracked(
      () => {
        if (itemsNow().has(clientId))
          saver.change((o) => removeItems(o, [clientId]))
      },
      { items: [clientId] }
    )
    deselect([clientId])
    setAnnouncement(`Deleted “${created.title}”.`)
  }

  function cancelQuick() {
    setQuick(null)
    paneRef.current?.focus({ preventScroll: true })
  }

  function onDragOver(event: DragEvent) {
    if (viewOnly) return
    const types = event.dataTransfer.types
    if (!types.includes(TASK_DRAG_TYPE) && !types.includes(PROJECT_DRAG_TYPE)) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }

  function onDrop(event: DragEvent) {
    if (viewOnly) return
    const projectId = Number(event.dataTransfer.getData(PROJECT_DRAG_TYPE))
    const project = projectId ? projectById.get(projectId) : undefined
    if (project) {
      event.preventDefault()
      addProjectSection(
        project,
        flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
      )
      return
    }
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
  // A line to an item in a collapsed section is not drawn, nor selected.
  const selectedLineList = lines.filter(
    (l) =>
      selectedLines.has(l.clientId) &&
      !hidden.has(l.source) &&
      !hidden.has(l.target)
  )
  /** "Connect to…": the items a line from the one selected item can go to. */
  const connectTargets =
    selectedItems.length === 1
      ? items.filter(
          (i) =>
            i.clientId !== selectedItems[0].clientId && !hidden.has(i.clientId)
        )
      : []
  const moving = topmost(selectedItems, itemById)
  const targets = sectionTargets(laid, moving)

  /**
   * "Move to section…" (spec 6.10): each item, with what it holds, to a
   * free place inside the section, which grows if needed; or, for "No
   * section", out to the right of the section it was in.
   */
  function moveTo(sectionId: string | null, which: readonly Item[] = moving) {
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
    const roots = which.filter((i) => i.parent !== sectionId)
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
        let outer = item
        for (
          let up = work.find((i) => i.clientId === outer.parent);
          up;
          up = work.find((i) => i.clientId === outer.parent)
        ) {
          outer = up
        }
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
    const what = roots.length === 1 ? nameOf(roots[0]) : `${roots.length} items`
    const into = sectionId ? itemById.get(sectionId) : undefined
    setAnnouncement(
      isSection(into)
        ? `Moved ${what} to the section “${into.data.name}”.`
        : `Took ${what} out of the section.`
    )
    const moves = projectMoves(
      roots.map((r) => ({ clientId: r.clientId, section: sectionId })),
      itemById,
      tasksById,
      projectById
    )
    void moveTasks(moves, beforeOf(moves))
  }

  /** "Take card out of section": out to the right of it; the task stays. */
  function onTakeOut(card: Card) {
    setSelected(new Set([card.clientId]))
    moveTo(null, [card])
  }

  useEffect(() => {
    cardActions.current = { moveBack: onMoveBack, takeOut: onTakeOut }
    latest.current = {
      serverItems: detail.items,
      tasksById,
      projectById,
      board: board.data ?? [],
      measured,
      lines,
    }
  })

  // The stored size of a note or text made, edited or restyled here follows
  // its measured size once its edit has ended: compared on every new
  // measurement, so a size that changes later (the field goes, a font
  // loads) is saved too, and one that does not change saves nothing.
  useEffect(() => {
    const changes: { clientId: string; fields: Fields }[] = []
    for (const id of resized.current) {
      const item = itemById.get(id)
      if (!isElement(item)) {
        // Taken off the canvas.
        resized.current.delete(id)
        continue
      }
      const size = measured[id]
      if (editing === id || !size) continue
      const next = elementSize(item, size)
      if (
        next.width !== Math.round(item.width) ||
        next.height !== Math.round(item.height)
      ) {
        changes.push({ clientId: id, fields: next })
      }
    }
    if (changes.length > 0) {
      history.amend(() => saver.change((o) => changeItems(o, changes)))
    }
  }, [measured, itemById, editing, saver, history])

  /**
   * Makes the canvas look as one side of a history step says (Undo:
   * before, Redo: after), and selects the items the step touched.
   */
  function applyStep(step: Step, side: "before" | "after") {
    const server = saver.server()
    const plan = planOf(step, side, drawnWith(saver, saver.getSnapshot()))
    saver.change((o) =>
      removeItems(
        restoreItems(
          changeItems(
            o,
            plan.change.map((item) => ({
              clientId: item.clientId,
              fields: fieldsOf(item),
            }))
          ),
          server.items,
          plan.restore
        ),
        plan.remove
      )
    )
    saver.changeConnectors((o) => {
      let next = o
      for (const line of plan.changeLines) {
        next = changeConnector(next, line.clientId, line.data)
      }
      next = restoreConnectors(next, server.connectors, plan.restoreLines)
      return removeConnectors(next, plan.removeLines)
    })
    setEditing(null)
    setSelected(new Set(itemsAfter(step, side)))
    setSelectedLines(new Set())
  }

  /** Ctrl+Z (spec 6.8): the last change on the canvas, taken back. */
  function undoCanvas() {
    const step = history.undo(applyStep)
    setAnnouncement(
      step ? "Undid the last change on the canvas." : "Nothing to undo."
    )
  }

  /** Ctrl+Shift+Z or Ctrl+Y: the change Undo took back, made again. */
  function redoCanvas() {
    const step = history.redo(applyStep)
    setAnnouncement(step ? "Redid the change." : "Nothing to redo.")
  }

  /** The part of the canvas in view, in canvas coordinates. */
  function viewRect(): Rect {
    const rect = paneRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0, width: 0, height: 0 }
    const a = flow.screenToFlowPosition({ x: rect.left, y: rect.top })
    const b = flow.screenToFlowPosition({ x: rect.right, y: rect.bottom })
    return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }
  }

  /** "1 item", "3 items". */
  const countOf = (n: number) => (n === 1 ? "1 item" : `${n} items`)

  /**
   * The selection as clipboard text (spec 6.2): the items, what the
   * selected sections hold and the lines between them. Null if nothing is
   * selected or it is too big for one save.
   */
  function copyText(): { text: string; clip: Clip } | null {
    const clip = copyOf(
      items,
      lines,
      moving.map((i) => i.clientId),
      { canvasId, id: crypto.randomUUID() }
    )
    if (!clip) return null
    const text = clipText(clip)
    if (text.length > CLIP_MAX_BYTES) {
      setProblem(
        "The selection is too big to copy at once. Copy it in smaller parts."
      )
      return null
    }
    return { text, clip }
  }

  /**
   * Pastes a copy (from this canvas or another): new items with their
   * lines, on top of the others, selected. A card of a task that is on this
   * canvas already (or not known here) is left out (spec 6.2).
   */
  function pasteClip(clip: Clip, at?: { x: number; y: number }) {
    if (clip.items.length === 0) return
    if (items.length + clip.items.length > ITEMS_MAX) {
      setProblem(
        `A canvas holds up to ${ITEMS_MAX} items, so ${countOf(clip.items.length)} more do not fit.`
      )
      return
    }
    // The server refuses a batch past the lines' limit too, every time.
    if (lines.length + clip.lines.length > LINES_MAX) {
      setProblem(
        `A canvas holds up to ${LINES_MAX} lines, so the ${clip.lines.length === 1 ? "line" : `${clip.lines.length} lines`} of this copy do not fit.`
      )
      return
    }
    const key = `${clip.id}:${canvasId}`
    const times = pasteCounts.get(key) ?? 0
    const place = at ?? pastePlace(clip, canvasId, times, viewRect())
    const pasted = pasteOf(clip, place, {
      canAdd: (taskId) => !onCanvas.has(taskId) && tasksById.has(taskId),
      top: topLayer(items),
      newId: () => crypto.randomUUID(),
    })
    if (!at) pasteCounts.set(key, times + 1)
    const left =
      pasted.skipped === 0
        ? ""
        : pasted.skipped === 1
          ? " A task card was left out: a task is on a canvas only once."
          : ` ${pasted.skipped} task cards were left out: a task is on a canvas only once.`
    if (pasted.items.length === 0) {
      setAnnouncement(`Nothing was added.${left}`)
      setNotice({ text: `Nothing was added.${left}` })
      return
    }
    saver.change((o) => restoreItems(o, [], pasted.items))
    if (pasted.lines.length > 0) {
      saver.changeConnectors((o) => restoreConnectors(o, [], pasted.lines))
    }
    const ids = new Set(pasted.items.map((i) => i.clientId))
    setSelected(
      new Set(
        pasted.items
          .filter((i) => i.parent === null || !ids.has(i.parent))
          .map((i) => i.clientId)
      )
    )
    setSelectedLines(new Set())
    const text = `${at ? "Duplicated" : "Pasted"} ${countOf(pasted.items.length)}.${left}`
    setAnnouncement(text)
    if (left) setNotice({ text })
  }

  /** Ctrl+D: a copy of the selection next to it, the clipboard untouched. */
  function duplicate() {
    const clip = copyOf(
      items,
      lines,
      moving.map((i) => i.clientId),
      { canvasId, id: crypto.randomUUID() }
    )
    if (!clip) return
    pasteClip(clip, {
      x: clip.origin.x + PASTE_STEP,
      y: clip.origin.y + PASTE_STEP,
    })
  }

  /** "Copy" in the selection's menu: the system clipboard, if allowed. */
  async function copyFromMenu() {
    const copied = copyText()
    if (!copied) return
    lastCopy = copied.text
    try {
      await navigator.clipboard.writeText(copied.text)
    } catch {
      // Kept in this tab; Ctrl+V pastes it here.
    }
    setAnnouncement(`Copied ${countOf(copied.clip.items.length)}.`)
  }

  /**
   * Bring to front (]) and Send to back ([): the selected items over or
   * under every other one, in the order they had (spec 6.2). Sections are
   * always under what they hold, so they keep their layer.
   */
  function restack(where: "front" | "back") {
    const chosen = new Set(selectedItems.map((i) => i.clientId))
    const list = selectedItems
      .filter((i) => !isSection(i))
      .toSorted((a, b) => a.z - b.z)
    if (list.length === 0) return
    const rest = items
      .filter((i) => !isSection(i) && !chosen.has(i.clientId))
      .map((i) => i.z)
    const base =
      where === "front"
        ? (rest.length > 0 ? Math.max(...rest) : 0) + 1
        : (rest.length > 0 ? Math.min(...rest) : 0) - list.length
    saver.change((o) =>
      changeItems(
        o,
        list.map((item, n) => ({
          clientId: item.clientId,
          fields: { z: base + n },
        }))
      )
    )
    setAnnouncement(
      where === "front"
        ? `Brought ${countOf(list.length)} to the front.`
        : `Sent ${countOf(list.length)} to the back.`
    )
  }

  /**
   * Arrows: the selection 1 px further, with Shift 10 px (spec 6.2). Taken
   * on the way down to a focused node and stopped there: React Flow's own
   * arrow keys would move the node 5 px more, as a drop (snapping, sections,
   * and a card's task to a project section's project).
   */
  function onArrowKey(event: KeyboardEvent) {
    if (!event.key.startsWith("Arrow")) return
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as HTMLElement
    if (target.closest("input, textarea, select, button")) return
    if (taskId !== undefined) return
    const dx =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0
    const dy = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0
    if (moving.length === 0 || viewOnly) {
      // Nothing selected (never in the view without editing): the arrows
      // pan the view, from the canvas or a focused item (spec 6.10), Shift
      // by five steps.
      if (target !== paneRef.current && !target.matches(GRAPH)) return
      event.preventDefault()
      event.stopPropagation()
      // A focused item panned out of view is no longer drawn, and its
      // focus would fall to the page: the canvas itself keeps it.
      if (target !== paneRef.current) {
        paneRef.current?.focus({ preventScroll: true })
      }
      const step = event.shiftKey ? PAN_STEP * 5 : PAN_STEP
      const { x, y, zoom } = flow.getViewport()
      const viewport = { x: x - dx * step, y: y - dy * step, zoom }
      void flow.setViewport(viewport)
      storeViewport(canvasId, viewport)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 10 : 1
    nudge(dx * step, dy * step)
  }

  /** The middle of an item or a line on the canvas, as it is drawn. */
  function middleOf(clientId: string): { x: number; y: number } | null {
    const byId = (id: string) => {
      const item = laid.find((i) => i.clientId === id)
      return item ? shownRect(item) : null
    }
    const rect = byId(clientId)
    if (rect) return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    const line = lines.find((l) => l.clientId === clientId)
    const from = line && byId(line.source)
    const to = line && byId(line.target)
    if (!from || !to) return null
    return {
      x: (from.x + from.width / 2 + to.x + to.width / 2) / 2,
      y: (from.y + from.height / 2 + to.y + to.height / 2) / 2,
    }
  }

  /**
   * Focuses an item or a line (its last stop with `last`), once React Flow
   * has drawn it: one just brought into view is drawn a frame later. If it
   * never is, the canvas keeps the focus, so Tab goes on from there.
   */
  function focusOn(clientId: string, last = false, tries = 20) {
    // A node left out of the rendering, or kept out of the page, takes no
    // focus: the move that brought it into view (Outline's go to, Tab to
    // an item off screen) shows the nodes again now, not when React Flow
    // says it ended (#385).
    showFar(false, true)
    const element = graphElement(paneRef.current, clientId)
    if (element) {
      const stops = last ? stopsIn(element) : [element]
      // Far out a card's buttons are hidden until the card has the focus
      // in it (#371), and a hidden button takes none: the card first.
      if (stops.length > 1) element.focus({ preventScroll: true })
      focusShown(stops[stops.length - 1], clientId)
      return
    }
    if (tries > 0) {
      requestAnimationFrame(() => focusOn(clientId, last, tries - 1))
    } else {
      paneRef.current?.focus({ preventScroll: true })
    }
  }

  /**
   * Whether an element is on screen in the canvas pane: with `whole`, all
   * of it (a control on an item), else any of it (an item or a line, as
   * React Flow's own focus check counts them).
   */
  function inView(element: HTMLElement, whole: boolean): boolean {
    const pane = paneRef.current?.getBoundingClientRect()
    const box = element.getBoundingClientRect()
    // No layout (a test without one): nothing to bring into view.
    if (!pane || pane.width === 0 || box.width === 0) return true
    return whole
      ? box.left >= pane.left &&
          box.right <= pane.right &&
          box.top >= pane.top &&
          box.bottom <= pane.bottom
      : box.right > pane.left &&
          box.left < pane.right &&
          box.bottom > pane.top &&
          box.top < pane.bottom
  }

  /**
   * Where the middle of the view goes to show an item: the item's middle,
   * or, for one bigger than the view (a big section), a point that shows
   * its top left with a margin, where its header and buttons are.
   */
  function viewPointOf(clientId: string): { x: number; y: number } | null {
    const middle = middleOf(clientId)
    const item = laid.find((i) => i.clientId === clientId)
    const pane = paneRef.current?.getBoundingClientRect()
    if (!middle || !item || !pane || pane.width === 0) return middle
    const rect = shownRect(item)
    const zoom = flow.getZoom()
    const width = pane.width / zoom
    const height = pane.height / zoom
    const margin = 40 / zoom
    return {
      x:
        rect.width > width - 2 * margin
          ? rect.x - margin + width / 2
          : middle.x,
      y:
        rect.height > height - 2 * margin
          ? rect.y - margin + height / 2
          : middle.y,
    }
  }

  /**
   * Focuses a Tab stop and moves the view so it shows: an item when none
   * of it does (see viewPointOf), a control on an item when not all of it.
   */
  function focusShown(stop: HTMLElement, clientId: string) {
    stop.focus({ preventScroll: true })
    const item = stop.matches(GRAPH)
    if (inView(stop, !item)) return
    let at: { x: number; y: number } | null
    if (item) {
      at = viewPointOf(clientId)
    } else {
      const box = stop.getBoundingClientRect()
      at = flow.screenToFlowPosition({
        x: box.left + box.width / 2,
        y: box.top + box.height / 2,
      })
    }
    if (at) {
      void flow.setCenter(at.x, at.y, { zoom: flow.getZoom(), duration: 0 })
    }
  }

  /** Tab's next stop: the item or line, brought into view if not drawn. */
  function tabTo(clientId: string, last: boolean) {
    if (!graphElement(paneRef.current, clientId)) {
      const at = viewPointOf(clientId)
      if (at) {
        void flow.setCenter(at.x, at.y, { zoom: flow.getZoom(), duration: 0 })
      }
    }
    focusOn(clientId, last)
  }

  /**
   * Tab on the canvas (spec 6.10): through the items in reading order, a
   * section and then what it holds, each item's own controls after it,
   * then the lines; Shift+Tab back. Past the last it goes on to the tools,
   * before the first back to the canvas itself. React Flow draws the items
   * in its own order and only those in view, so the browser's order would
   * skip some and jump about.
   */
  function onTabKey(event: KeyboardEvent) {
    if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey)
      return
    const pane = paneRef.current
    if (!pane) return
    const target = event.target as HTMLElement
    const back = event.shiftKey
    const host = target.closest<HTMLElement>(GRAPH)
    if (host) {
      const stops = stopsIn(host)
      const at = stops.indexOf(target)
      if (at === -1) return
      const next = back ? at - 1 : at + 1
      if (next >= 0 && next < stops.length) {
        event.preventDefault()
        focusShown(stops[next], host.dataset.id ?? "")
        return
      }
      leave(event, host.dataset.id ?? null, back, host)
      return
    }
    if (target === pane) {
      if (!back) leave(event, null, false, pane)
      return
    }
    // Shift+Tab from the tools and the other controls over the canvas:
    // back into the items, at the last one, not wherever React Flow drew it.
    if (back && pane.contains(target)) {
      const all = tabbables()
      const before = all[all.indexOf(target) - 1]
      if (before && pane.contains(before) && before.closest(GRAPH)) {
        event.preventDefault()
        const last = tabOrder.at(-1)
        if (last === undefined) pane.focus()
        else tabTo(last, true)
      }
    }
  }

  /** Tab off an item (or off the canvas, current null) to the next stop. */
  function leave(
    event: KeyboardEvent,
    current: string | null,
    back: boolean,
    from: HTMLElement
  ) {
    const next = stepIn(tabOrder, current, back)
    if (next < 0) {
      event.preventDefault()
      paneRef.current?.focus()
    } else if (next < tabOrder.length) {
      event.preventDefault()
      tabTo(tabOrder[next], back)
    } else {
      const after = tabbables().find(
        (el) =>
          el !== paneRef.current &&
          !el.closest(GRAPH) &&
          (from.compareDocumentPosition(el) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0
      )
      if (after) {
        event.preventDefault()
        after.focus()
      }
    }
  }

  /**
   * goTo in the view without editing (#227): the item or line in the
   * middle of the view and focused, nothing selected and nothing saved. An
   * item in a collapsed section stays hidden there (expanding it would
   * change the canvas), so the outermost collapsed section is shown; so is
   * the one that hides an end of a line.
   */
  function showOnly(clientId: string) {
    // On a phone the Outline covers most of the canvas: it makes way.
    setOutlineOpen(false)
    /** The outermost collapsed section an item lies in, if any. */
    const hiddenIn = (id: string): string | null => {
      const item = itemById.get(id)
      let closed: string | null = null
      for (
        let section = item?.parent ? itemById.get(item.parent) : undefined;
        section;
        section = section.parent ? itemById.get(section.parent) : undefined
      ) {
        if (isSection(section) && section.data.collapsed) {
          closed = section.clientId
        }
      }
      return closed
    }
    // A line is hidden with either of its ends: its first hidden end's
    // section is shown then.
    const line = itemById.has(clientId)
      ? undefined
      : lines.find((l) => l.clientId === clientId)
    const shown = line
      ? (hiddenIn(line.source) ?? hiddenIn(line.target) ?? clientId)
      : (hiddenIn(clientId) ?? clientId)
    const at = viewPointOf(shown)
    if (!at) return focusOn(shown)
    void flow
      .setCenter(at.x, at.y, {
        zoom: flow.getZoom(),
        duration: motionDuration(300),
      })
      .then(() => focusOn(shown))
  }

  /**
   * A click in the Outline (#226, spec 6.10): the item or line in the
   * middle of the view, selected and focused. What a collapsed section
   * hides is shown first.
   */
  function goTo(clientId: string) {
    if (viewOnly) return showOnly(clientId)
    const item = itemById.get(clientId)
    const line = item ? undefined : lines.find((l) => l.clientId === clientId)
    if (!item && !line) return
    const ends = item
      ? [item]
      : [line!.source, line!.target].map((id) => itemById.get(id))
    const closed = new Set<string>()
    for (const end of ends) {
      for (
        let section = end?.parent ? itemById.get(end.parent) : undefined;
        section;
        section = section.parent ? itemById.get(section.parent) : undefined
      ) {
        if (isSection(section) && section.data.collapsed) {
          closed.add(section.clientId)
        }
      }
    }
    if (closed.size > 0) {
      // One change for all of them: one Undo closes them again.
      const opened = [...closed].flatMap((id) => {
        const section = itemById.get(id)
        return isSection(section) ? [section] : []
      })
      saver.change((o) =>
        changeItems(
          o,
          opened.map((section) => ({
            clientId: section.clientId,
            fields: { data: { ...section.data, collapsed: false } },
          }))
        )
      )
      setAnnouncement(
        opened.length === 1
          ? `Expanded the section “${opened[0].data.name}”.`
          : `Expanded ${opened.length} sections.`
      )
    }
    setSelected(item ? new Set([clientId]) : new Set())
    setSelectedLines(line ? new Set([clientId]) : new Set())
    const at = viewPointOf(clientId)
    if (!at) return focusOn(clientId)
    void flow
      .setCenter(at.x, at.y, {
        zoom: flow.getZoom(),
        duration: motionDuration(300),
      })
      .then(() => focusOn(clientId))
  }
  useEffect(() => {
    goToRef.current = goTo
    panelActions.current = {
      add: (task) => addAt(task, middleOfView()),
      addProject: (project) => addProjectSection(project, middleOfView()),
    }
  })

  function nudge(dx: number, dy: number) {
    const places = withContents(
      laid,
      new Map(moving.map((i) => [i.clientId, { x: i.x + dx, y: i.y + dy }]))
    )
    saver.change((o) =>
      changeItems(
        o,
        [...places].map(([clientId, at]) => ({ clientId, fields: at }))
      )
    )
  }

  // The latest copy and paste for the page's clipboard events, set once:
  // a copy or a paste goes to the canvas only while the focus is on it.
  const clipboard = useRef<{
    copy(event: ClipboardEvent): void
    paste(event: ClipboardEvent): void
  }>(null)
  useEffect(() => {
    clipboard.current = {
      copy(event) {
        if (selectedItems.length === 0 || taskId !== undefined) return
        const copied = copyText()
        event.preventDefault()
        if (!copied) return
        lastCopy = copied.text
        event.clipboardData?.setData("text/plain", copied.text)
        setAnnouncement(`Copied ${countOf(copied.clip.items.length)}.`)
      },
      paste(event) {
        if (taskId !== undefined || viewOnly) return
        const text = event.clipboardData?.getData("text/plain") ?? ""
        // The copy kept in this tab only for a clipboard with nothing on
        // it: one with a picture, say, is not a canvas copy.
        const empty = (event.clipboardData?.types.length ?? 0) === 0
        const clip =
          parseClip(text) ?? (empty && lastCopy ? parseClip(lastCopy) : null)
        if (!clip) return
        event.preventDefault()
        pasteClip(clip)
      },
    }
  })
  useEffect(() => {
    const on = (kind: "copy" | "paste") => (event: ClipboardEvent) => {
      const pane = paneRef.current
      const focus = document.activeElement
      if (!pane || !focus || !pane.contains(focus) || isTyping(focus)) return
      clipboard.current?.[kind](event)
    }
    const copy = on("copy")
    const paste = on("paste")
    document.addEventListener("copy", copy)
    document.addEventListener("paste", paste)
    return () => {
      document.removeEventListener("copy", copy)
      document.removeEventListener("paste", paste)
    }
  }, [])

  // Alt held while dragging turns snapping off (spec 6.2).
  useEffect(() => {
    const track = (event: { altKey: boolean }) => {
      altHeld.current = event.altKey
    }
    const lost = () => {
      altHeld.current = false
    }
    window.addEventListener("keydown", track)
    window.addEventListener("keyup", track)
    window.addEventListener("pointermove", track)
    window.addEventListener("blur", lost)
    return () => {
      window.removeEventListener("keydown", track)
      window.removeEventListener("keyup", track)
      window.removeEventListener("pointermove", track)
      window.removeEventListener("blur", lost)
    }
  }, [])

  /**
   * Picks a tool. The Section, Shape, Pen and Eraser tools clear the
   * selection: what they draw does not use it, and the selection bar would
   * cover their hint and choices over the canvas (top center too).
   */
  function pickTool(next: Tool) {
    setTool(next)
    if (
      next === "section" ||
      next === "shape" ||
      next === "pen" ||
      next === "eraser"
    ) {
      setSelected(new Set())
      setSelectedLines(new Set())
    }
  }

  /**
   * Keys with focus on the canvas: Enter opens the focused card, renames
   * the focused section or edits the focused note, text or shape, Delete
   * and Backspace take the selected items off; V, K, N, T, S, F, P, E and C pick a
   * tool, Esc puts it away, and Enter with one of them opens Quick Create or
   * puts a note, a text, a shape or a section in the middle of the view; Shift+1,
   * Shift+0 and Ctrl+0 (spec 6.1).
   */
  function onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement
    if (target.closest("input, textarea, select, button")) return
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey
    const mod = (event.ctrlKey || event.metaKey) && !event.altKey
    // The letter on the key, as the layout has it (Ctrl+Y on QWERTZ is Y);
    // the key's place only for a layout without Latin letters (Ctrl+Я).
    const key = /^[a-z]$/i.test(event.key)
      ? event.key.toLowerCase()
      : /^Key[A-Z]$/.test(event.code)
        ? event.code.slice(3).toLowerCase()
        : event.key
    // The view without editing (#227) keeps only the keys that look:
    // zoom, fit, 100 % and Enter on a card for its details.
    if (viewOnly && !viewingKey(event)) return
    if (mod && key === "z") {
      event.preventDefault()
      if (taskId !== undefined) return
      if (event.shiftKey) redoCanvas()
      else undoCanvas()
      return
    }
    if (mod && !event.shiftKey && key === "y") {
      event.preventDefault()
      if (taskId === undefined) redoCanvas()
      return
    }
    if (mod && !event.shiftKey && key === "a") {
      event.preventDefault()
      setSelected(
        new Set(
          items.filter((i) => !hidden.has(i.clientId)).map((i) => i.clientId)
        )
      )
      setSelectedLines(new Set())
      return
    }
    if (mod && !event.shiftKey && key === "d") {
      event.preventDefault()
      if (taskId === undefined && moving.length > 0) duplicate()
      return
    }
    if (plain && (event.key === "]" || event.code === "BracketRight")) {
      event.preventDefault()
      restack("front")
      return
    }
    if (plain && (event.key === "[" || event.code === "BracketLeft")) {
      event.preventDefault()
      restack("back")
      return
    }
    if (
      plain &&
      (event.key === "+" || event.key === "=" || event.code === "NumpadAdd")
    ) {
      event.preventDefault()
      void flow.zoomIn()
      return
    }
    if (
      plain &&
      (event.key === "-" ||
        event.key === "_" ||
        event.code === "NumpadSubtract")
    ) {
      event.preventDefault()
      void flow.zoomOut()
      return
    }
    if (event.key === "Escape" && tool !== "select") {
      event.preventDefault()
      setTool("select")
      return
    }
    if (plain && (event.key === "v" || event.key === "V")) {
      setTool("select")
      return
    }
    if (plain && (event.key === "f" || event.key === "F")) {
      pickTool("section")
      return
    }
    if (plain && (event.key === "k" || event.key === "K")) {
      setTool("task")
      return
    }
    if (plain && (event.key === "n" || event.key === "N")) {
      setTool("note")
      return
    }
    if (plain && (event.key === "t" || event.key === "T")) {
      setTool("text")
      return
    }
    if (plain && (event.key === "c" || event.key === "C")) {
      setTool("connector")
      return
    }
    if (plain && (event.key === "s" || event.key === "S")) {
      pickTool("shape")
      return
    }
    if (plain && (event.key === "p" || event.key === "P")) {
      pickTool("pen")
      return
    }
    if (plain && (event.key === "e" || event.key === "E")) {
      pickTool("eraser")
      return
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      if (taskId !== undefined) return
      if (selectedLineList.length > 0) {
        event.preventDefault()
        removeLines(selectedLineList.map((l) => l.clientId))
      }
      if (selectedItems.length > 0) {
        event.preventDefault()
        requestRemove(selectedItems.map((i) => i.clientId))
      }
      return
    }
    if (event.key === "Enter") {
      if (tool === "task") {
        event.preventDefault()
        openQuick(middleOfView())
        return
      }
      if (tool === "note" || tool === "text") {
        event.preventDefault()
        placeElement(tool, middleOfView())
        return
      }
      if (tool === "shape") {
        event.preventDefault()
        placeShape(middleOfView())
        return
      }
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
      } else if (viewOnly) {
        return
      } else if (isWritable(item)) {
        event.preventDefault()
        edit(item.clientId)
      } else if (isSection(item)) {
        event.preventDefault()
        editName(item.clientId)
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
        {!viewOnly && (
          <div className="flex items-center">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              disabled={!undoState.canUndo}
              onClick={() => {
                undoCanvas()
                paneRef.current?.focus({ preventScroll: true })
              }}
            >
              <Undo2Icon aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
              disabled={!undoState.canRedo}
              onClick={() => {
                redoCanvas()
                paneRef.current?.focus({ preventScroll: true })
              }}
            >
              <Redo2Icon aria-hidden="true" />
            </Button>
          </div>
        )}
        {!viewOnly && (
          <Button
            ref={panelButton}
            variant="ghost"
            size="sm"
            className="ml-auto"
            aria-pressed={panelOpen}
            // Names the panel only while it is in the page.
            aria-controls={overCanvas && panelOpen ? panelId : undefined}
            onClick={() => setPanelOpen((v) => !v)}
          >
            {panelOpen ? (
              <PanelLeftCloseIcon data-icon="inline-start" aria-hidden="true" />
            ) : (
              <PanelLeftOpenIcon data-icon="inline-start" aria-hidden="true" />
            )}
            Tasks panel
          </Button>
        )}
        <Button
          ref={outlineButton}
          variant="ghost"
          size="sm"
          className={cn(viewOnly && "ml-auto")}
          aria-pressed={outlineOpen}
          title="The canvas as a list"
          onClick={() => setOutlineOpen((v) => !v)}
        >
          <ListTreeIcon data-icon="inline-start" aria-hidden="true" />
          Outline
        </Button>
      </header>
      {viewOnly && (
        <p className="flex items-center gap-2 border-b bg-muted px-3 py-2 text-sm text-muted-foreground">
          <MonitorIcon aria-hidden="true" className="size-4 shrink-0" />
          Editing is available on a larger screen
        </p>
      )}
      <div className="relative flex min-h-0 flex-1">
        {panelOpen && !viewOnly && (
          // Narrower than 1024 px it lies over the canvas's left edge and
          // Esc closes it, back to its button (spec 6.11).
          <div
            id={panelId}
            className={cn(
              "flex",
              overCanvas &&
                "absolute inset-y-0 left-0 z-20 max-w-full shadow-lg"
            )}
            onKeyDown={(event) => {
              if (!overCanvas || event.key !== "Escape") return
              if (event.defaultPrevented) return
              // Esc in a search with words first clears them (the
              // browser's own), the next one closes the panel.
              const field = event.target
              if (
                field instanceof HTMLInputElement &&
                field.type === "search" &&
                field.value !== ""
              ) {
                return
              }
              event.preventDefault()
              setPanelOpen(false)
              panelButton.current?.focus()
            }}
          >
            <TasksPanel
              tasks={board.data}
              failed={board.isError}
              onCanvas={onCanvas}
              projects={projects.data}
              onAdd={addFromPanel}
              projectsOnCanvas={projectsOnCanvas}
              onAddProject={addProjectFromPanel}
            />
          </div>
        )}
        <div
          ref={paneRef}
          className={cn(
            "canvas-editor relative min-w-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
            tool === "connector" && "canvas-connecting",
            viewOnly && "canvas-view-only"
          )}
          // The canvas is a Tab stop, and a click on its empty part focuses
          // it (not the page), so its keys (V, F, Shift+1, the arrows…)
          // work after it; Tab goes on to the items (spec 6.10).
          tabIndex={0}
          role="group"
          aria-roledescription="canvas"
          aria-label={`Canvas ${detail.canvas.name}`}
          aria-describedby={keysId}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onKeyDown={onKeyDown}
          onKeyDownCapture={(event) => {
            onTabKey(event)
            onArrowKey(event)
          }}
        >
          <p id={keysId} className="sr-only">
            {viewOnly
              ? "Editing is available on a larger screen. Tab goes through the items in reading order, Enter opens a card's task, and the arrow keys pan the view. Outline, above the canvas, lists all of it."
              : "Tab goes through the items in reading order, a section and then what it holds. The arrow keys pan the view when nothing is selected. Outline, above the canvas, lists all of it."}
          </p>
          <ReactFlow<CanvasNode, ConnectorEdge>
            nodes={flowNodes}
            onNodesChange={onNodesChange}
            nodeTypes={nodeTypes}
            edges={flowEdges}
            onEdgesChange={onEdgesChange}
            edgeTypes={edgeTypes}
            // A line may end on any of an item's four handles, or anywhere
            // on it (onConnectEnd); it never changes a task.
            connectionMode={ConnectionMode.Loose}
            onConnectEnd={onConnectEnd}
            isValidConnection={(c) => c.source !== c.target}
            onNodeDoubleClick={(_, node) => {
              // In the view the tap before it has opened the task already.
              if (viewOnly) return
              if (node.type === "task") open(node.data.task.id)
              else if (node.type === "section") editName(node.id)
              else edit(node.id)
            }}
            // On a phone a tap on a card opens its task: nothing there
            // selects, and a double tap zooms the page on some phones.
            onNodeClick={
              viewOnly
                ? (event, node) => {
                    if (node.type !== "task") return
                    if ((event.target as Element).closest("button")) return
                    // A double tap is two taps: the second opens nothing
                    // more (no second history entry to go back through).
                    if (taskId === String(node.data.task.id)) return
                    open(node.data.task.id)
                  }
                : undefined
            }
            // The view without editing (#227): nothing moves, connects or
            // gets selected; a drag (one finger) pans, a pinch zooms.
            nodesDraggable={!viewOnly}
            nodesConnectable={!viewOnly}
            elementsSelectable={!viewOnly}
            onMoveStart={() => {
              viewMoving.current = true
              window.clearTimeout(farEnd.current)
              moveSteps.current = 0
            }}
            onMove={(_, viewport: Viewport) => followFar(viewport.zoom)}
            onMoveEnd={(_, viewport: Viewport) => {
              viewMoving.current = false
              endFarSoon()
              if (!culled.current) startTransition(() => setCulling(false))
              storeViewport(canvasId, viewport)
            }}
            defaultViewport={initialViewport ?? undefined}
            fitView={fitOnOpen && (itemsShown || items.length > 0)}
            fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
            onlyRenderVisibleElements={
              frozen === null && culls(culling, items.length)
            }
            colorMode={theme}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            panOnScroll
            selectionOnDrag={!viewOnly}
            panOnDrag={viewOnly ? true : [1]}
            selectionKeyCode={null}
            multiSelectionKeyCode="Shift"
            // Space + the left button pans under every tool (#408), with
            // SpaceHand: React Flow's own Space pans only on the empty pane,
            // and a card pressed would still move.
            panActivationKeyCode={null}
            // React Flow would listen on the whole page: a key pressed in the
            // task's details or the panel would take cards off behind them.
            // onKeyDown on the pane handles Delete and Backspace instead.
            deleteKeyCode={null}
            zoomOnDoubleClick={false}
            onDoubleClick={viewOnly ? undefined : onPaneDoubleClick}
            // The pane around it is the canvas, named after it.
            aria-label="Items on the canvas"
            ariaLabelConfig={viewOnly ? VIEW_ARIA_LABELS : ARIA_LABELS}
          >
            <ZoomDetail pane={paneRef} />
            {farLayer && (
              <FarLayer items={farItems} looks={farLooks} lines={farLines} />
            )}
            {tool === "section" && (
              <FrameDrawer
                hint="Drag to draw a section, or click to place one. Esc to stop."
                frameClassName="rounded-xl"
                onDraw={onDraw}
              />
            )}
            {tool === "shape" && (
              <FrameDrawer
                hint="Drag to draw, Shift for even sides, or click to place. Esc to stop."
                evenSides
                frameClassName={
                  shapeKind === "ellipse"
                    ? "rounded-[50%]"
                    : shapeKind === "rounded"
                      ? "rounded-xl"
                      : "rounded-sm"
                }
                onDraw={onDrawShape}
              >
                <ShapeKinds
                  kind={shapeKind}
                  onKind={setShapeKind}
                  onEscape={() => {
                    setTool("select")
                    paneRef.current?.focus({ preventScroll: true })
                  }}
                />
              </FrameDrawer>
            )}
            {tool === "pen" && (
              <PenLayer size={penSize} color={penColor} onStroke={onStroke}>
                <PenOptions
                  size={penSize}
                  color={penColor}
                  onSize={setPenSize}
                  onColor={setPenColor}
                />
              </PenLayer>
            )}
            {tool === "eraser" && (
              <EraserLayer
                onTouch={onErase}
                onDone={finishErasing}
                onCancel={forgetErasing}
              />
            )}
            {tool === "connector" && (
              <ConnectorDrawer itemAt={itemAt} onConnect={connect} />
            )}
            {tool === "task" && (
              <Placer
                hint="Click where the new task goes. Esc to stop."
                onPlace={(point) => openQuick(flow.screenToFlowPosition(point))}
              />
            )}
            {(tool === "note" || tool === "text") && (
              <Placer
                hint={
                  tool === "note"
                    ? "Click where the note goes. Esc to stop."
                    : "Click where the text goes. Esc to stop."
                }
                onPlace={(point) =>
                  placeElement(tool, flow.screenToFlowPosition(point))
                }
              />
            )}
            <SpaceHand scope={paneRef} on={!viewOnly} />
            {quick && (
              <ViewportPortal>
                <QuickCreateField
                  {...quickPlace(laid, quick, projectById)}
                  onSubmit={submitQuick}
                  onCancel={cancelQuick}
                />
              </ViewportPortal>
            )}
            <Guides guides={guides} />
            {!viewOnly && <ToolBar tool={tool} onTool={pickTool} />}
            <ZoomControls
              minimap={minimap}
              onMinimap={() => setMinimap((v) => !v)}
            />
            {minimap && farLayer && (
              <FarMiniMap items={farItems} looks={farLooks} label="Minimap" />
            )}
            {minimap && !farLayer && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                className="!mb-16"
                ariaLabel="Minimap"
                nodeColor={(node) =>
                  node.type === "section" || node.type === "drawing"
                    ? "transparent"
                    : "var(--xy-minimap-node-background-color)"
                }
                nodeStrokeColor={(node) =>
                  node.type === "section" || node.type === "drawing"
                    ? "var(--muted-foreground)"
                    : "none"
                }
                nodeStrokeWidth={4}
              />
            )}
            {selectedItems.length > 0 && !viewOnly && (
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
                      ? `1 ${selectedItems[0].kind === "section" ? "section" : selectedItems[0].kind} selected`
                      : `${selectedItems.length} items selected`}
                </span>
                {selectedItems.length === 1 &&
                  selectedItems[0].kind === "note" && (
                    <NoteControls
                      key={selectedItems[0].clientId}
                      note={selectedItems[0]}
                      converting={converting === selectedItems[0].clientId}
                      editing={editing === selectedItems[0].clientId}
                      onColor={(color) => {
                        const note = selectedItems[0] as Note
                        restyle(note.clientId, { ...note.data, color })
                      }}
                      onEdit={() => edit(selectedItems[0].clientId)}
                      onConvert={() =>
                        void convertNote(selectedItems[0].clientId)
                      }
                    />
                  )}
                {selectedItems.length === 1 &&
                  selectedItems[0].kind === "shape" && (
                    <ShapeControls
                      key={selectedItems[0].clientId}
                      shape={selectedItems[0]}
                      onChange={(fields) => {
                        const shape = selectedItems[0] as Shape
                        restyle(shape.clientId, { ...shape.data, ...fields })
                      }}
                      onResize={(fields) =>
                        saver.change((o) =>
                          changeItems(o, [
                            { clientId: selectedItems[0].clientId, fields },
                          ])
                        )
                      }
                      onEdit={() => edit(selectedItems[0].clientId)}
                    />
                  )}
                {selectedItems.length === 1 &&
                  selectedItems[0].kind === "drawing" && (
                    <DrawingControls
                      key={selectedItems[0].clientId}
                      drawing={selectedItems[0]}
                      onChange={(fields) => {
                        const drawing = selectedItems[0] as Drawing
                        restyle(drawing.clientId, {
                          ...drawing.data,
                          ...fields,
                        })
                      }}
                    />
                  )}
                {selectedItems.length === 1 &&
                  selectedItems[0].kind === "text" && (
                    <TextControls
                      key={selectedItems[0].clientId}
                      text={selectedItems[0]}
                      onChange={(fields) => {
                        const text = selectedItems[0] as Text
                        restyle(text.clientId, { ...text.data, ...fields })
                      }}
                      onEdit={() => edit(selectedItems[0].clientId)}
                    />
                  )}
                {selectedItems.length === 1 && isSection(selectedItems[0]) && (
                  <SectionSize
                    key={selectedItems[0].clientId}
                    section={selectedItems[0]}
                    onResize={(fields) =>
                      saver.change((o) =>
                        changeItems(o, [
                          { clientId: selectedItems[0].clientId, fields },
                        ])
                      )
                    }
                  />
                )}
                {onlyCards && selectedCards.length === 1 && (
                  <SizeField
                    key={selectedCards[0].clientId}
                    label="Width"
                    min={CARD_MIN_WIDTH}
                    max={CARD_MAX_WIDTH}
                    value={selectedCards[0].width}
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
                          // A project section moves the task too: the
                          // menu says which sections are.
                          aria-label={
                            section.projectId !== null
                              ? `Project section: ${section.data.name}`
                              : undefined
                          }
                        >
                          {section.projectId !== null && (
                            <FolderIcon
                              aria-hidden="true"
                              style={{
                                color:
                                  projectById.get(section.projectId)?.color ??
                                  undefined,
                              }}
                            />
                          )}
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
                {connectTargets.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={<Button size="sm" variant="ghost" />}
                    >
                      <SplineIcon data-icon="inline-start" aria-hidden="true" />
                      Connect to…
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="max-h-72 min-w-48">
                      {connectTargets.map((item) => (
                        <DropdownMenuItem
                          key={item.clientId}
                          onClick={() =>
                            connect(selectedItems[0].clientId, item.clientId)
                          }
                        >
                          <span className="truncate">
                            {item.kind === "task"
                              ? (tasksById.get(item.taskId)?.title ?? "Card")
                              : item.kind === "section"
                                ? `Section: ${item.data.name}`
                                : item.kind === "note"
                                  ? `Note: ${firstLine(item.data.text) || "empty"}`
                                  : item.kind === "shape"
                                    ? `${shapeTitle(item.data.shape)}: ${firstLine(item.data.text) || "empty"}`
                                    : item.kind === "drawing"
                                      ? `Drawing, ${sizeName(item.data.size)}`
                                      : `Text: ${firstLine(item.data.text) || "empty"}`}
                          </span>
                        </DropdownMenuItem>
                      ))}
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
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="More actions"
                        title="More actions"
                      />
                    }
                  >
                    <EllipsisIcon aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="min-w-48">
                    <DropdownMenuItem onClick={() => void copyFromMenu()}>
                      <CopyIcon aria-hidden="true" />
                      Copy
                      <DropdownMenuShortcut>Ctrl+C</DropdownMenuShortcut>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={duplicate}>
                      <CopyPlusIcon aria-hidden="true" />
                      Duplicate
                      <DropdownMenuShortcut>Ctrl+D</DropdownMenuShortcut>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={selectedItems.every(isSection)}
                      onClick={() => restack("front")}
                    >
                      <BringToFrontIcon aria-hidden="true" />
                      Bring to front
                      <DropdownMenuShortcut>]</DropdownMenuShortcut>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={selectedItems.every(isSection)}
                      onClick={() => restack("back")}
                    >
                      <SendToBackIcon aria-hidden="true" />
                      Send to back
                      <DropdownMenuShortcut>[</DropdownMenuShortcut>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </Panel>
            )}
            {!viewOnly &&
              selectedItems.length === 0 &&
              selectedLineList.length === 1 && (
                <ConnectorBar
                  line={selectedLineList[0]}
                  name={
                    edges.find((e) => e.id === selectedLineList[0].clientId)
                      ?.ariaLabel ?? "Line"
                  }
                  onChange={(data) =>
                    changeLine(selectedLineList[0].clientId, data)
                  }
                  onRemove={() => removeLines([selectedLineList[0].clientId])}
                />
              )}
          </ReactFlow>
          {items.length === 0 && tool === "select" && !quick && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
              <p className="max-w-xs rounded-lg border bg-card/90 p-4 text-center text-sm text-muted-foreground shadow-xs">
                {viewOnly
                  ? "This canvas is empty. Open it on a larger screen to add tasks and notes."
                  : "This canvas is empty. Drag a task from the panel, or press + next to it to put it in the middle of the view. To create a new task, double-click the canvas or press K; for a note, press N."}
              </p>
            </div>
          )}
          {notice && (
            <NoticeBar notice={notice} onClose={() => setNotice(null)} />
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
        {outlineOpen && (
          // Narrower than 1024 px the Outline too lies over the canvas.
          <div
            className={cn(
              "flex",
              overCanvas &&
                "absolute inset-y-0 right-0 z-20 max-w-full shadow-lg"
            )}
          >
            <CanvasOutline
              outline={outline}
              lines={lineList}
              nameOf={outlineName}
              onGo={goToLatest}
              onClose={closeOutline}
            />
          </div>
        )}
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
