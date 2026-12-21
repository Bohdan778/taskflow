/**
 * How the canvas editor lays itself out by the width of the window (#227,
 * spec 6.11):
 *
 * - "full", 1024 px and wider: the whole editor, the Tasks panel beside
 *   the canvas;
 * - "overlay", 768 to 1023 px: the whole editor, the Tasks panel and the
 *   Outline open over the canvas instead of taking its room;
 * - "view", narrower than 768 px: a view of the canvas without editing:
 *   pan, zoom, open a task, mark it done.
 */
import { useSyncExternalStore } from "react"

export type CanvasLayout = "full" | "overlay" | "view"

/** The narrowest width with the editing tools (the app's own mobile line). */
export const EDIT_MIN_WIDTH = 768
/** The narrowest width with the Tasks panel beside the canvas. */
export const FULL_MIN_WIDTH = 1024

const VIEW_QUERY = `(max-width: ${EDIT_MIN_WIDTH - 1}px)`
const OVERLAY_QUERY = `(max-width: ${FULL_MIN_WIDTH - 1}px)`

/** The layout for a window this wide, in CSS pixels. */
export function layoutForWidth(width: number): CanvasLayout {
  if (width < EDIT_MIN_WIDTH) return "view"
  if (width < FULL_MIN_WIDTH) return "overlay"
  return "full"
}

function subscribe(onChange: () => void) {
  const queries = [VIEW_QUERY, OVERLAY_QUERY].map((q) => window.matchMedia(q))
  for (const query of queries) query.addEventListener("change", onChange)
  return () => {
    for (const query of queries) query.removeEventListener("change", onChange)
  }
}

function current(): CanvasLayout {
  if (window.matchMedia(VIEW_QUERY).matches) return "view"
  if (window.matchMedia(OVERLAY_QUERY).matches) return "overlay"
  return "full"
}

/**
 * Calls `onStart` each time the window becomes narrower than 768 px: from
 * the media query's own change event, so before React draws the view.
 * Returns the unsubscribe.
 */
export function onViewStart(onStart: () => void): () => void {
  const query = window.matchMedia(VIEW_QUERY)
  const onChange = (event: MediaQueryListEvent) => {
    if (event.matches) onStart()
  }
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

/**
 * The layout for the window as it is now, and again when it is resized or
 * the phone turned. Read during render, so a phone opens the view on the
 * first paint, never the editor for a frame.
 */
export function useCanvasLayout(): CanvasLayout {
  return useSyncExternalStore(subscribe, current)
}

type Key = {
  key: string
  code: string
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
}

/**
 * Whether the view without editing reads this key on the canvas: + and -
 * (zoom), Shift+1 (fit), Shift+0 and Ctrl+0 (100 %) and Enter (a card's
 * details). The arrows (pan) and Tab (the items in reading order) are read
 * before it; every other key there would edit, and is left alone.
 */
export function viewingKey(event: Key): boolean {
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey
  const mod = event.ctrlKey || event.metaKey
  if (event.key === "Enter") return true
  if (plain && ["+", "=", "-", "_"].includes(event.key)) return true
  if (plain && ["NumpadAdd", "NumpadSubtract"].includes(event.code)) {
    return true
  }
  if (event.shiftKey && (event.code === "Digit1" || event.key === "!")) {
    return true
  }
  if (event.shiftKey && event.code === "Digit0") return true
  return mod && event.key === "0"
}
