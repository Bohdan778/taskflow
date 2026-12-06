import { KeyboardCode, type KeyboardCoordinateGetter } from "@dnd-kit/core"
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable"

const VERTICAL: readonly string[] = [KeyboardCode.Up, KeyboardCode.Down]

/**
 * Arrow keys for a card being dragged with the keyboard: dnd-kit's
 * sortableKeyboardCoordinates (step to the nearest card or column in that
 * direction), told which targets each key may reach. Up and Down move the
 * card among the cards of its own column; Left and Right take it to another
 * column. Unfiltered, columns won where they should not: the card's own
 * column (wider than its cards) was the nearest target to the left, and
 * the top of every column lies above the card, so Up on the first card
 * jumped to whichever column was nearest.
 *
 * The card's column is its SortableContext id, which the board sets to the
 * column's droppable id.
 */
export const boardKeyboardCoordinates: KeyboardCoordinateGetter = (
  event,
  args
) => {
  const { active, droppableContainers } = args.context
  const own = active?.data.current?.sortable?.containerId
  if (own === undefined) return sortableKeyboardCoordinates(event, args)
  const vertical = VERTICAL.includes(event.code)
  const reachable = droppableContainers.getEnabled().filter((entry) => {
    const inOwn =
      entry.id === own || entry.data.current?.sortable?.containerId === own
    return vertical ? inOwn && entry.id !== own : !inOwn
  })
  const targets = {
    getEnabled: () => reachable,
    get: (id: Parameters<typeof droppableContainers.get>[0]) =>
      droppableContainers.get(id),
  } as typeof droppableContainers
  return sortableKeyboardCoordinates(event, {
    ...args,
    context: { ...args.context, droppableContainers: targets },
  })
}
