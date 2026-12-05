export const SIDEBAR_STORAGE_KEY = "taskflow.sidebar"

// Reading or writing localStorage throws when the browser blocks storage;
// the sidebar then simply starts expanded on every visit.

/** Whether the desktop sidebar starts expanded; it does unless collapsed before. */
export function readSidebarOpen(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) !== "collapsed"
  } catch {
    return true
  }
}

export function storeSidebarOpen(open: boolean) {
  try {
    window.localStorage.setItem(
      SIDEBAR_STORAGE_KEY,
      open ? "expanded" : "collapsed"
    )
  } catch {
    // Blocked or full: the choice still holds until the page reloads.
  }
}
