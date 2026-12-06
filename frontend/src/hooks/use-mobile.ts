import { useSyncExternalStore } from "react"

const MOBILE_BREAKPOINT = 768
const MOBILE_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

function subscribe(onChange: () => void) {
  const query = window.matchMedia(MOBILE_QUERY)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

function isMobile() {
  return window.matchMedia(MOBILE_QUERY).matches
}

/**
 * True below 768 px. Read during render, so a phone gets the mobile layout
 * on the first paint instead of the desktop one for a frame.
 */
export function useIsMobile() {
  return useSyncExternalStore(subscribe, isMobile)
}
