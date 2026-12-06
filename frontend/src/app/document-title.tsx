import { useEffect, useSyncExternalStore } from "react"
import { useMatches } from "react-router"

/** What a route in routes.tsx may carry in its `handle`. */
export type RouteHandle = {
  /** The page's name in the browser tab, before " · TaskFlow". */
  title?: string
  /**
   * Routes with the same page name are one page: moving between them is no
   * move to another page, so focus stays where it is (the task panel at
   * /tasks/:taskId opens over /tasks). Without it the pathname is the page.
   */
  page?: string
}

const APP_NAME = "TaskFlow"

export function formatTitle(title?: string): string {
  return title ? `${title} · ${APP_NAME}` : APP_NAME
}

// The title a page shows for itself (PageTitle), over its route's title.
let ownTitle: { title: string } | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setOwnTitle(next: { title: string } | null) {
  ownTitle = next
  listeners.forEach((listener) => listener())
}

/**
 * Names the browser tab after something the page shows, while it is
 * mounted: a task's details are named after the task, which only the page
 * knows once it has loaded. The route's title comes back when it unmounts.
 */
export function PageTitle({ title }: { title: string }) {
  useEffect(() => {
    const entry = { title }
    setOwnTitle(entry)
    return () => {
      // A newer PageTitle may have taken over already.
      if (ownTitle === entry) setOwnTitle(null)
    }
  }, [title])
  return null
}

/**
 * Names the browser tab after the page: the title of the deepest matched
 * route that has one, so a page inside the layout names itself, not the
 * layout. Lives in the root route, so it covers the pages outside the layout
 * too (login, register, 404). A PageTitle wins over the routes' titles, and
 * a fixed `title` wins over both: for the
 * root error page, which replaces the root route's element and this with it.
 */
export function DocumentTitle({ title: fixedTitle }: { title?: string }) {
  const matches = useMatches()
  const pageTitle = useSyncExternalStore(subscribe, () => ownTitle?.title)
  const title =
    fixedTitle ??
    pageTitle ??
    matches
      .map((match) => (match.handle as RouteHandle | undefined)?.title)
      .findLast((title) => title !== undefined)

  useEffect(() => {
    document.title = formatTitle(title)
  }, [title])

  return null
}
