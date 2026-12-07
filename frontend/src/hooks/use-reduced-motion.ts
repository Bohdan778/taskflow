import { useSyncExternalStore } from "react"

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)"

function subscribe(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION_QUERY)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

function prefersReducedMotion() {
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

/**
 * True when the user asked the system for less motion. For animations that
 * CSS cannot turn off, such as Recharts' line drawing; it follows the setting
 * when it changes.
 */
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, prefersReducedMotion)
}
