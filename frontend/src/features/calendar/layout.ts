/**
 * Day layout: which column each chip takes when chips overlap on screen.
 * Pure minutes in, columns out; the views turn columns into left and width.
 */

/** An event's part on one day, as `segmentOn` gives it (minutes from midnight). */
export type DaySegment = { id: number; top: number; height: number }

export type DayColumn = { column: number; columns: number }

/**
 * Lays out the chips of one day side by side, as Google Calendar does.
 * `minHeight` (minutes) is the least height a chip takes on screen, so two
 * chips overlap when their drawn extents intersect, even if the events
 * themselves only touch (a 15-minute event is drawn taller than 15 minutes).
 *
 * Chips are grouped into clusters: runs where each chip starts before the
 * furthest drawn end so far. A cluster is as wide as its busiest point, and
 * every chip in it shares that column count, so chips in a cluster line up;
 * a lone chip elsewhere in the day keeps the full width. Within a cluster a
 * chip takes the first column that is free by its top.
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

  let cluster: { id: number; column: number }[] = []
  let columnEnds: number[] = [] // drawn end of the last chip in each column
  let clusterEnd = -Infinity

  const closeCluster = () => {
    for (const { id, column } of cluster) {
      layout.set(id, { column, columns: columnEnds.length })
    }
    cluster = []
    columnEnds = []
  }

  for (const segment of sorted) {
    if (segment.top >= clusterEnd) closeCluster()
    let column = columnEnds.findIndex((end) => end <= segment.top)
    if (column === -1) column = columnEnds.length
    columnEnds[column] = drawnEnd(segment)
    clusterEnd = Math.max(clusterEnd, drawnEnd(segment))
    cluster.push({ id: segment.id, column })
  }
  closeCluster()
  return layout
}
