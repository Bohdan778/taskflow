/**
 * Project sections (#219, spec 6.5) as pure functions: which project a
 * section stands for, which dropped cards change their task's project, which
 * cards lie in a project section while their task is in another project, and
 * where "Add N open tasks" puts the cards.
 *
 * The canvas changes a task's project only when a card lands in an active
 * project's section from somewhere else. A card taken out of a project
 * section, or moved inside it, leaves its task alone: "no project" is never
 * set from the canvas.
 */
import { placeIn } from "@/features/canvas/sections"
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  type Card,
  type Item,
  type Section,
} from "@/features/canvas/sync"
import type { Project } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"

/**
 * The project a section stands for: null for a plain section, and for one
 * whose project is no longer in the list (deleted: the server makes it a
 * plain section, keeping its name).
 */
export function sectionProject(
  section: Item | undefined,
  projectById: ReadonlyMap<number, Project>
): Project | null {
  if (section?.kind !== "section" || section.projectId === null) return null
  return projectById.get(section.projectId) ?? null
}

/** Whether a task card may land in the section: not an archived project's. */
export function isClosed(
  section: Section,
  projectById: ReadonlyMap<number, Project>
): boolean {
  return sectionProject(section, projectById)?.status === "archived"
}

/**
 * The items as the editor shows them: a project section with its
 * project's name, and closed (it takes no task card) when that project is
 * archived. The editor's items and every later read of the canvas (after a
 * server answer) go through this, so they agree on which sections are open.
 */
export function asShown(
  items: readonly Item[],
  projectById: ReadonlyMap<number, Project>
): Item[] {
  return items.map((i) => {
    if (i.kind !== "section") return i
    const project = sectionProject(i, projectById)
    if (!project) return i
    return {
      ...i,
      data: { ...i.data, name: project.name },
      ...(isClosed(i, projectById) ? { closed: true } : {}),
    }
  })
}

export type ProjectMove = {
  clientId: string
  taskId: number
  title: string
  /** The task's project before the move; null: none. */
  from: number | null
  to: Project
  /** The section the card was put in (its client_id). */
  section: string
}

/**
 * The task changes a drop makes: each card that lands in an active
 * project's section it did not lie in, whose task is in another project or
 * none. `landed` is where each moved item lands (sections.ts `landings`).
 */
export function projectMoves(
  landed: readonly { clientId: string; section: string | null }[],
  itemById: ReadonlyMap<string, Item>,
  tasksById: ReadonlyMap<number, Task>,
  projectById: ReadonlyMap<number, Project>
): ProjectMove[] {
  const moves: ProjectMove[] = []
  for (const { clientId, section } of landed) {
    const card = itemById.get(clientId)
    if (card?.kind !== "task" || section === null || card.parent === section) {
      continue
    }
    const project = sectionProject(itemById.get(section), projectById)
    const task = tasksById.get(card.taskId)
    if (!project || project.status !== "active" || !task) continue
    if (task.project_id === project.id) continue
    moves.push({
      clientId,
      taskId: task.id,
      title: task.title,
      from: task.project_id ?? null,
      to: project,
      section,
    })
  }
  return moves
}

/**
 * The project section a card lies in while its task is in another project
 * (moved in Tasks, say): the card says "In another project". Undefined when
 * the card is not in a project section or its task is in that project.
 */
export function otherProjectSection(
  card: Card,
  itemById: ReadonlyMap<string, Item>,
  task: Task | undefined,
  projectById: ReadonlyMap<number, Project>
): Project | undefined {
  if (card.parent === null || !task) return undefined
  const project = sectionProject(itemById.get(card.parent), projectById)
  if (!project || task.project_id === project.id) return undefined
  return project
}

/** The open tasks of a project not on the canvas yet, in the board's order. */
export function openTasksOf(
  tasks: readonly Task[],
  projectId: number,
  onCanvas: ReadonlySet<number>
): Task[] {
  return tasks.filter(
    (t) =>
      t.project_id === projectId &&
      (t.status === "todo" || t.status === "in_progress") &&
      !onCanvas.has(t.id)
  )
}

/**
 * Places for `count` new cards in a section, row by row from its top left
 * (as "Move to section…" places one), and the section's new size if they do
 * not fit (null if they do).
 */
export function gridIn(
  items: readonly Item[],
  section: Section,
  count: number
): {
  places: { x: number; y: number }[]
  grow: { width: number; height: number } | null
} {
  const size = { width: CARD_WIDTH, height: CARD_HEIGHT }
  let work: Item[] = [...items]
  let current = section
  let grow: { width: number; height: number } | null = null
  const places: { x: number; y: number }[] = []
  for (let i = 0; i < count; i++) {
    const spot = placeIn(work, current, size)
    places.push({ x: spot.x, y: spot.y })
    if (spot.grow) {
      grow = spot.grow
      current = { ...current, ...spot.grow }
    }
    work = [
      ...work.map((it) => (it.clientId === current.clientId ? current : it)),
      {
        kind: "task",
        clientId: `grid-${i}`,
        id: null,
        taskId: -1,
        parent: section.clientId,
        x: spot.x,
        y: spot.y,
        z: 0,
        ...size,
      },
    ]
  }
  return { places, grow }
}
