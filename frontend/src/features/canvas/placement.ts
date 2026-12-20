/**
 * Where "Add to canvas" puts a card (spec 6.4): in the middle of the view,
 * or, if a card is there already, in the nearest free place around it, so
 * cards added one after another sit side by side instead of on top of each
 * other.
 */
type Rect = { x: number; y: number; width: number; height: number }

const GAP = 24

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width + GAP &&
    b.x < a.x + a.width + GAP &&
    a.y < b.y + b.height + GAP &&
    b.y < a.y + a.height + GAP
  )
}

/**
 * The top left corner for a card of `size` whose middle should be at
 * `middle`: there if it is free, else the closest free cell of a grid of
 * card-sized steps around it (ring by ring, the nearest first).
 */
export function freeSpot(
  cards: readonly Rect[],
  middle: { x: number; y: number },
  size: { width: number; height: number }
): { x: number; y: number } {
  const origin = {
    x: Math.round(middle.x - size.width / 2),
    y: Math.round(middle.y - size.height / 2),
  }
  const stepX = size.width + GAP
  const stepY = size.height + GAP
  for (let ring = 0; ring <= 20; ring++) {
    const cells: { dx: number; dy: number }[] = []
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) === ring)
          cells.push({ dx, dy })
      }
    }
    // Nearest first; on a tie, below before above and right before left.
    cells.sort(
      (a, b) =>
        Math.hypot(a.dx * stepX, a.dy * stepY) -
          Math.hypot(b.dx * stepX, b.dy * stepY) ||
        b.dy - a.dy ||
        b.dx - a.dx
    )
    for (const { dx, dy } of cells) {
      const spot = { x: origin.x + dx * stepX, y: origin.y + dy * stepY }
      if (!cards.some((c) => overlaps(c, { ...spot, ...size }))) return spot
    }
  }
  return origin
}
