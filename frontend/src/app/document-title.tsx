import { useEffect } from "react"
import { useMatches } from "react-router"

/** What a route in routes.tsx may carry in its `handle`. */
export type RouteHandle = {
  /** The page's name in the browser tab, before " · TaskFlow". */
  title?: string
}

const APP_NAME = "TaskFlow"

export function formatTitle(title?: string): string {
  return title ? `${title} · ${APP_NAME}` : APP_NAME
}

/**
 * Names the browser tab after the page: the title of the deepest matched
 * route that has one, so a page inside the layout names itself, not the
 * layout. Lives in the root route, so it covers the pages outside the layout
 * too (login, register, 404). A fixed `title` wins over the routes': for the
 * root error page, which replaces the root route's element and this with it.
 */
export function DocumentTitle({ title: fixedTitle }: { title?: string }) {
  const matches = useMatches()
  const title =
    fixedTitle ??
    matches
      .map((match) => (match.handle as RouteHandle | undefined)?.title)
      .findLast((title) => title !== undefined)

  useEffect(() => {
    document.title = formatTitle(title)
  }, [title])

  return null
}
