/**
 * Day layout: which column each chip takes when chips overlap on screen.
 * Pure minutes in, columns out; the views turn columns into left and width.
 */

/** An event's part on one day, as `segmentOn` gives it (minutes from midnight). */
export type DaySegment = { id: number; top: number; height: number }

/**
 * `column` of `columns` across the day, and `offset`: minutes to draw the
 * chip lower (and shorter) than its start, below the chip before it.
 */
export type DayColumn = { column: number; columns: number; offset: number }

/**
 * Lays out the chips of one day. `minHeight` (minutes) is the least height a
 * chip takes on screen, so two chips overlap when their drawn extents
 * intersect, even if the events themselves only touch (a 15-minute event is
 * drawn taller than 15 minutes).
 *
 * Chips are grouped into clusters: runs where each chip starts before the
 * furthest drawn end so far. A cluster is as wide as its busiest point, and
 * every chip in it shares that column count, so chips in a cluster line up;
 * a lone chip elsewhere in the day keeps the full width. Within a cluster a
 * chip takes the first column that is free by its top.
 *
 * A chip that overlaps the chips before it only where they are drawn past
 * their end (no event runs on into it) starts a new cluster instead: it is
 * pushed down below them by `offset` and keeps the full width, as long as
 * more than `minHeight` of it is left. So a 2-hour meeting right after a
 * 15-minute standup is not drawn at half the width for 2 hours (#123). The
 * database refuses events that overlap in time (#23), so this is the usual
 * case; side by side remains for short events in a row and real overlaps.
 */
export function layoutDay(
  segments: DaySegment[],
  minHeight: number
): Map<number, DayColumn> {
  const sorted = [...segments].sort(
    (a, b) => a.top - b.top || b.height - a.height || a.id - b.id
  )
  const layout = new Map<number, DayColumn>()
  const drawnEnd = (s: DaySegment) => s.top + Math.max(s.height, minHeight)

  let cluster: { id: number; column: number; offset: number }[] = []
  let columnEnds: number[] = [] // drawn end of the last chip in each column
  let clusterEnd = -Infinity
  let realEnd = -Infinity // where the events placed so far really end

  const closeCluster = () => {
    for (const { id, column, offset } of cluster) {
      layout.set(id, { column, columns: columnEnds.length, offset })
    }
    cluster = []
    columnEnds = []
  }

  for (const [i, segment] of sorted.entries()) {
    let offset = 0
    // Sorted by top, so the next segment is the first that could start
    // above where this one would be pushed to.
    const next = sorted[i + 1]
    if (segment.top >= clusterEnd) {
      closeCluster()
    } else if (
      realEnd <= segment.top &&
      drawnEnd(segment) - clusterEnd > minHeight &&
      (next === undefined || next.top >= clusterEnd)
    ) {
      // Overlaps only drawn overflow, stays taller than a chip below it, and
      // no later chip starts above it: that one would land on the chips
      // before, which keep the full width once the cluster closes.
      offset = clusterEnd - segment.top
      closeCluster()
    }
    let column = columnEnds.findIndex((end) => end <= segment.top + offset)
    if (column === -1) column = columnEnds.length
    columnEnds[column] = drawnEnd(segment)
    clusterEnd = Math.max(clusterEnd, drawnEnd(segment))
    realEnd = Math.max(realEnd, segment.top + segment.height)
    cluster.push({ id: segment.id, column, offset })
  }
  closeCluster()
  return layout
}
