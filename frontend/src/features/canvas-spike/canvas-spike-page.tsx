/**
 * SPIKE #213 (temporary branch, never merged into main): answers the five
 * questions of #213 with a working prototype at /canvas-spike?n=500.
 *
 * - 500 or 2000 generated cards (?n=), optional onlyRenderVisibleElements
 *   (?visible=1), for the measurements in scripts/spike/canvas-perf.mjs;
 * - a project section with a section inside it (nested nodes); a card
 *   dragged over a section lights it up and drops into it;
 * - a side panel whose tasks go onto the canvas by HTML5 drag or by the
 *   "Add to canvas" button (no action needs drag only).
 */
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type NodeTypes,
  type OnNodeDrag,
} from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import { useCallback, useMemo, useState, type DragEvent } from "react"
import { useSearchParams } from "react-router"

import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"

import "./canvas-spike.css"
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  center,
  generateCanvas,
  reparent,
  sectionAt,
  type CanvasNode,
  type Rect,
  type TaskNode,
} from "./model"
import { SectionBoxNode, TaskCardNode } from "./nodes"

const nodeTypes: NodeTypes = { task: TaskCardNode, section: SectionBoxNode }

/** The drag type of a task from the side panel. */
export const TASK_DRAG_TYPE = "application/x-taskflow-task"

const PANEL_TASKS = [
  { id: "panel-1", title: "Write the canvas spike report" },
  { id: "panel-2", title: "Book a room for the demo" },
  { id: "panel-3", title: "Fix field border contrast" },
]

function panelCard(
  task: (typeof PANEL_TASKS)[number],
  position: { x: number; y: number }
): TaskNode {
  return {
    id: task.id,
    type: "task",
    position,
    data: {
      title: task.title,
      status: "todo",
      priority: 3,
      due: null,
      projectColor: null,
      projectName: null,
    },
  }
}

function useCount() {
  const [params] = useSearchParams()
  const n = Number(params.get("n") ?? 500)
  return {
    count: Number.isInteger(n) ? Math.min(Math.max(n, 0), 2000) : 500,
    visibleOnly: params.get("visible") === "1",
  }
}

function SpikeCanvas() {
  const { count, visibleOnly } = useCount()
  const { theme } = useTheme()
  const flow = useReactFlow<CanvasNode>()
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(
    useMemo(() => generateCanvas(count), [count])
  )
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const onCanvas = new Set(nodes.map((n) => n.id))

  /** Every section's box in canvas coordinates. */
  const sectionRects = useCallback(
    (except?: string) =>
      flow
        .getNodes()
        .filter((n) => n.type === "section" && n.id !== except)
        .map((n) => {
          const internal = flow.getInternalNode(n.id)
          const at = internal?.internals.positionAbsolute ?? n.position
          return {
            id: n.id,
            rect: {
              x: at.x,
              y: at.y,
              width: n.width ?? n.measured?.width ?? 0,
              height: n.height ?? n.measured?.height ?? 0,
            },
          }
        }),
    [flow]
  )

  const cardRect = useCallback(
    (id: string): Rect | null => {
      const internal = flow.getInternalNode(id)
      if (!internal) return null
      return {
        ...internal.internals.positionAbsolute,
        width: internal.measured.width ?? CARD_WIDTH,
        height: internal.measured.height ?? CARD_HEIGHT,
      }
    },
    [flow]
  )

  const onNodeDrag: OnNodeDrag<CanvasNode> = useCallback(
    (_, node) => {
      if (node.type !== "task") return
      const rect = cardRect(node.id)
      const target = rect ? sectionAt(sectionRects(), center(rect)) : null
      setDropTarget((current) => (current === target ? current : target))
    },
    [cardRect, sectionRects]
  )

  const onNodeDragStop: OnNodeDrag<CanvasNode> = useCallback(
    (_, node) => {
      setDropTarget(null)
      if (node.type !== "task") return
      const rect = cardRect(node.id)
      if (!rect) return
      const target = sectionAt(sectionRects(), center(rect))
      if (target === (node.parentId ?? null)) return
      const parent = target ? flow.getInternalNode(target) : undefined
      setNodes((current) =>
        reparent(
          current,
          node.id,
          target,
          { x: rect.x, y: rect.y },
          parent?.internals.positionAbsolute ?? null
        )
      )
    },
    [cardRect, flow, sectionRects, setNodes]
  )

  /** Adds a panel task at a canvas point, inside the section there if any. */
  const addAt = useCallback(
    (taskId: string, point: { x: number; y: number }) => {
      const task = PANEL_TASKS.find((t) => t.id === taskId)
      if (!task || flow.getNode(taskId)) return
      const at = { x: point.x - CARD_WIDTH / 2, y: point.y - CARD_HEIGHT / 2 }
      const target = sectionAt(sectionRects(), point)
      const parent = target ? flow.getInternalNode(target) : undefined
      setNodes((current) =>
        reparent(
          [...current, panelCard(task, at)],
          task.id,
          target,
          at,
          parent?.internals.positionAbsolute ?? null
        )
      )
    },
    [flow, sectionRects, setNodes]
  )

  const onDragOver = useCallback((event: DragEvent) => {
    if (!event.dataTransfer.types.includes(TASK_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }, [])

  const onDrop = useCallback(
    (event: DragEvent) => {
      const taskId = event.dataTransfer.getData(TASK_DRAG_TYPE)
      if (!taskId) return
      event.preventDefault()
      addAt(
        taskId,
        flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
      )
    },
    [addAt, flow]
  )

  /** "Add to canvas" puts the card in the middle of the view. */
  const addToView = useCallback(
    (taskId: string) => {
      const pane = document
        .querySelector(".react-flow")
        ?.getBoundingClientRect()
      const middle = pane
        ? { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 }
        : { x: 0, y: 0 }
      addAt(taskId, flow.screenToFlowPosition(middle))
    },
    [addAt, flow]
  )

  const shown = useMemo(
    () =>
      nodes.map((n) =>
        n.type === "section" &&
        Boolean(n.data.dropTarget) !== (n.id === dropTarget)
          ? { ...n, data: { ...n.data, dropTarget: n.id === dropTarget } }
          : n
      ),
    [nodes, dropTarget]
  )

  return (
    <div className="flex h-svh min-h-96 overflow-hidden bg-background text-foreground">
      <aside
        aria-label="Tasks not on the canvas"
        className="flex w-64 shrink-0 flex-col gap-2 border-r bg-card p-3"
      >
        <h2 className="text-sm font-semibold">Tasks</h2>
        <ul className="flex flex-col gap-2">
          {PANEL_TASKS.filter((t) => !onCanvas.has(t.id)).map((task) => (
            <li
              key={task.id}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(TASK_DRAG_TYPE, task.id)
                event.dataTransfer.effectAllowed = "copy"
              }}
              className="flex cursor-grab flex-col gap-1 rounded-lg border bg-background p-2 text-sm"
            >
              {task.title}
              <Button
                size="sm"
                variant="outline"
                onClick={() => addToView(task.id)}
              >
                Add to canvas
              </Button>
            </li>
          ))}
        </ul>
      </aside>
      <div className="min-w-0 flex-1" onDragOver={onDragOver} onDrop={onDrop}>
        <ReactFlow<CanvasNode>
          nodes={shown}
          onNodesChange={onNodesChange}
          nodeTypes={nodeTypes}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onInit={(instance) => {
            // For scripts/spike/canvas-perf.mjs: when to start measuring,
            // and where each card ended up after a drop.
            Object.assign(window, {
              __canvasSpikeReady: true,
              __canvasSpikeFlow: instance,
            })
          }}
          onlyRenderVisibleElements={visibleOnly}
          colorMode={theme}
          minZoom={0.1}
          maxZoom={4}
          defaultViewport={{ x: 24, y: 24, zoom: 1 }}
          aria-label="Canvas"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>
      </div>
    </div>
  )
}

export function CanvasSpikePage() {
  return (
    <ReactFlowProvider>
      <SpikeCanvas />
    </ReactFlowProvider>
  )
}
