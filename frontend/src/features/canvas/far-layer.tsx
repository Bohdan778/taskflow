import { useStore, ViewportPortal } from "@xyflow/react"
import { memo, useDeferredValue, useMemo, useState } from "react"

import {
  farView,
  type FarLine,
  type FarLooks,
  type FarView,
} from "@/features/canvas/far-view"
import type { Item } from "@/features/canvas/sync"
import { CULL_AGAIN_ZOOM } from "@/features/canvas/zoom-detail"

/**
 * The far view of a big canvas (#385, far-view.ts) in the viewport: React
 * Flow moves and scales it with the canvas. canvas-editor.css shows it only
 * while the pane says data-far (a move far out, canvas-editor-page.tsx),
 * in place of the nodes.
 *
 * Only a picture: it takes no pointer and screen readers skip it; the
 * nodes stay what they find. It is made only far out (under 30 %; a far
 * move starts under 25 %), so an edit nearer in never builds it again; the
 * last one made stays for a far move that zooms in.
 */
export const FarLayer = memo(function FarLayer({
  items,
  looks,
  lines,
}: {
  items: readonly Item[]
  looks: FarLooks
  lines: readonly FarLine[]
}) {
  const far = useStore((s) => s.transform[2] < CULL_AGAIN_ZOOM)
  // Built when React has time: an edit far out (or a batch of sizes
  // measured while zooming out) draws the nodes first.
  const shownItems = useDeferredValue(items)
  const shownLooks = useDeferredValue(looks)
  const shownLines = useDeferredValue(lines)
  const fresh = useMemo(
    () => (far ? farView(shownItems, shownLooks, shownLines) : null),
    [far, shownItems, shownLooks, shownLines]
  )
  // A far move lasts to its end, however far in it zooms: the view made
  // far out stays while nearer in (nothing is edited during a move).
  const [kept, setKept] = useState<FarView | null>(null)
  if (fresh && fresh !== kept) setKept(fresh)
  const view = fresh ?? kept
  if (!view || view.paths.length === 0) return null
  return (
    <ViewportPortal>
      <svg
        aria-hidden="true"
        data-testid="canvas-far-layer"
        className="canvas-far-layer pointer-events-none absolute overflow-visible"
        style={{ left: view.x, top: view.y }}
        width={view.width}
        height={view.height}
      >
        {view.paths.map((path) => (
          <path
            key={path.key}
            className={path.className}
            d={path.d}
            style={{
              fill: path.fill,
              stroke: path.stroke,
              strokeWidth: path.strokeWidth,
            }}
          />
        ))}
      </svg>
    </ViewportPortal>
  )
})
