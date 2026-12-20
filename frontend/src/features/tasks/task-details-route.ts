/**
 * Where a task's details live (#214). The details open over a page at
 * `<page>/tasks/:taskId`, so closing them goes back to the page; the Tasks
 * page keeps its own `/tasks/:taskId`. A page is a pathname with no
 * trailing slash, such as `/canvas/3`.
 */
export const TASKS_PAGE = "/tasks"

export function taskDetailsPath(page: string, id: number): string {
  return page === TASKS_PAGE ? `${TASKS_PAGE}/${id}` : `${page}/tasks/${id}`
}

/**
 * The history state of a link that opens the details from the page under
 * them: closing then goes back in history instead of adding an entry, so
 * Back after closing does not reopen the task.
 */
export const openedFromPageState = { taskDetailsFromPage: true } as const

export function isOpenedFromPage(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as { taskDetailsFromPage?: unknown }).taskDetailsFromPage === true
  )
}
