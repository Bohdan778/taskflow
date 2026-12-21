/**
 * Quick Create (#220, spec 6.4) as pure functions: where the new task's
 * card goes for a point of the canvas, and which project the task gets.
 *
 * The card is centred on the point (the double click, the click of the
 * Task tool, the middle of the view), so the section it lands in is the
 * one under that point, as for a dropped card (sections.ts dropTarget). In
 * an active project's section the task is made in that project; anywhere
 * else, an archived project's section included (it takes no task card),
 * without one.
 */
import { dropTarget, type Rect } from "@/features/canvas/sections"
import { sectionProject } from "@/features/canvas/project-sections"
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  type Card,
  type Item,
} from "@/features/canvas/sync"
import type { Project } from "@/features/tasks/api"

/** tasks.title is String(200) on the server. */
export const TITLE_MAX = 200

export type QuickPlace = {
  /** The new card, in canvas coordinates. */
  rect: Rect
  /** The section it lands in (its client_id), or null. */
  parent: string | null
  /** The project the new task is made in, or null for none. */
  project: Project | null
}

/** A card of the usual size with its middle at `point`, in whole pixels. */
export function quickRect(point: { x: number; y: number }): Rect {
  return {
    x: Math.round(point.x - CARD_WIDTH / 2),
    y: Math.round(point.y - CARD_HEIGHT / 2),
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
  }
}

/** Where Quick Create at `point` puts the card, and the task's project. */
export function quickPlace(
  items: readonly Item[],
  point: { x: number; y: number },
  projectById: ReadonlyMap<number, Project>
): QuickPlace {
  const rect = quickRect(point)
  // A card that is not on the canvas yet: dropTarget asks only whether a
  // task card may lie in each section.
  const probe: Card = {
    kind: "task",
    clientId: "",
    id: null,
    taskId: 0,
    parent: null,
    z: 0,
    ...rect,
  }
  const parent = dropTarget(items, probe, rect)
  const found = sectionProject(
    items.find((i) => i.clientId === parent),
    projectById
  )
  return {
    rect,
    parent,
    project: found?.status === "active" ? found : null,
  }
}

/**
 * Where the card goes once the task exists, made in `chosen` (null: no
 * project) when Enter was pressed. The canvas may have changed while the
 * server answered: the card goes in the section now under the point only
 * if that section would give the same project, else in none, so a task's
 * project and its card's section never disagree.
 */
export function quickPlaceAfter(
  items: readonly Item[],
  point: { x: number; y: number },
  projectById: ReadonlyMap<number, Project>,
  chosen: Project | null
): Pick<QuickPlace, "rect" | "parent"> {
  const { rect, parent, project } = quickPlace(items, point, projectById)
  const same = (project?.id ?? null) === (chosen?.id ?? null)
  return { rect, parent: same ? parent : null }
}

/** The title to send: trimmed, or null when nothing is left. */
export function quickTitle(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === "" ? null : trimmed.slice(0, TITLE_MAX)
}
