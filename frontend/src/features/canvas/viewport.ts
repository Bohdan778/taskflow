/**
 * Where the user left each canvas: its pan and zoom, kept in this browser
 * only (spec 6.1), never sent to the server.
 */
export type Viewport = { x: number; y: number; zoom: number }

/** The zoom range of the editor, 10–400 % (spec 6.1). */
export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 4

const key = (canvasId: number) => `taskflow.canvas-viewport.${canvasId}`

/** The saved view of a canvas, or null if none (or it is unreadable). */
export function readViewport(canvasId: number): Viewport | null {
  try {
    const raw = localStorage.getItem(key(canvasId))
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<Viewport>
    const { x, y, zoom } = value
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof zoom !== "number" ||
      ![x, y, zoom].every(Number.isFinite)
    ) {
      return null
    }
    return { x, y, zoom: Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM) }
  } catch {
    return null
  }
}

export function storeViewport(canvasId: number, viewport: Viewport) {
  try {
    localStorage.setItem(
      key(canvasId),
      JSON.stringify({ x: viewport.x, y: viewport.y, zoom: viewport.zoom })
    )
  } catch {
    // Storage full or off: the view simply is not remembered.
  }
}

/**
 * How long a move of the view lasts: `ms`, or none when the user asked the
 * system for less motion (prefers-reduced-motion, spec 6.10).
 */
export function motionDuration(ms: number): number {
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  return reduced ? 0 : ms
}
