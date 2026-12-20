/**
 * SPIKE #213 (not for main): the canvas's model as plain functions, so the
 * rules that matter (which section a card lands in, how a card changes
 * parent) are tested without React Flow or a browser.
 */
import type { Node } from "@xyflow/react"

export type Point = { x: number; y: number }
export type Rect = Point & { width: number; height: number }

export type TaskCardData = {
  title: string
  status: "todo" | "in_progress" | "done"
  priority: number
  due: string | null
  projectColor: string | null
  projectName: string | null
}

export type SectionData = {
  title: string
  /** A project section shows "Move to <project>" when a card is over it. */
  projectName: string | null
  /** Set while a dragged card is over this section. */
  dropTarget?: boolean
}

export type TaskNode = Node<TaskCardData, "task">
export type SectionNode = Node<SectionData, "section">
export type CanvasNode = TaskNode | SectionNode

export const CARD_WIDTH = 240
export const CARD_HEIGHT = 96
const GAP = 24
/** Cards start right of the sections, so the sections stay in view. */
const GRID_LEFT = 1000

const STATUSES: TaskCardData["status"][] = ["todo", "in_progress", "done"]
const PROJECTS = [
  { name: "Website", color: "#0f766e" },
  { name: "Diploma", color: "#7c3aed" },
  null,
]

/** n cards on a grid, plus a project section holding a plain section. */
export function generateCanvas(n: number, columns = 25): CanvasNode[] {
  const sections: SectionNode[] = [
    {
      id: "section-project",
      type: "section",
      position: { x: 0, y: 0 },
      width: 900,
      height: 640,
      data: { title: "Website", projectName: "Website" },
    },
    {
      id: "section-inner",
      type: "section",
      parentId: "section-project",
      position: { x: 40, y: 340 },
      width: 560,
      height: 260,
      data: { title: "This week", projectName: null },
    },
  ]
  const cards: TaskNode[] = Array.from({ length: n }, (_, index) => {
    const project = PROJECTS[index % PROJECTS.length]
    return {
      id: `task-${index + 1}`,
      type: "task",
      position: {
        x: GRID_LEFT + (index % columns) * (CARD_WIDTH + GAP),
        y: Math.floor(index / columns) * (CARD_HEIGHT + GAP),
      },
      data: {
        title: `Task ${index + 1}: ${index % 4 === 0 ? "a longer title that wraps onto a second line" : "short"}`,
        status: STATUSES[index % STATUSES.length],
        priority: (index % 4) + 1,
        due: index % 5 === 0 ? "2026-12-24" : null,
        projectColor: project?.color ?? null,
        projectName: project?.name ?? null,
      },
    }
  })
  return [...sections, ...cards]
}

export function center(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}

function holds(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  )
}

/**
 * The innermost section (the smallest that holds the point), or null for the
 * open canvas. Sections nest, so several may hold it.
 */
export function sectionAt(
  sections: { id: string; rect: Rect }[],
  point: Point
): string | null {
  let best: { id: string; area: number } | null = null
  for (const { id, rect } of sections) {
    if (!holds(rect, point)) continue
    const area = rect.width * rect.height
    if (!best || area < best.area) best = { id, area }
  }
  return best?.id ?? null
}

/**
 * Moves a node into a section (or onto the open canvas when sectionId is
 * null). React Flow keeps a child's position relative to its parent and
 * needs the parent earlier in the array than the child, so the node moves
 * to the end with its position converted.
 */
export function reparent<N extends CanvasNode>(
  nodes: N[],
  nodeId: string,
  sectionId: string | null,
  absolute: Point,
  sectionAbsolute: Point | null
): N[] {
  const node = nodes.find((n) => n.id === nodeId)
  if (!node) return nodes
  const position =
    sectionId && sectionAbsolute
      ? { x: absolute.x - sectionAbsolute.x, y: absolute.y - sectionAbsolute.y }
      : absolute
  const moved = {
    ...node,
    parentId: sectionId ?? undefined,
    position,
  }
  return [...nodes.filter((n) => n.id !== nodeId), moved]
}
