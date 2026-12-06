import type { UseQueryResult } from "@tanstack/react-query"
import { type ReactNode, useEffect, useRef, useState } from "react"

import { ErrorState, LoadingState } from "@/components/states"

type EmptyProps<T> =
  | { isEmpty: (data: T) => boolean; empty: ReactNode }
  | { isEmpty?: undefined; empty?: undefined }

type QueryStateProps<T> = EmptyProps<T> & {
  query: UseQueryResult<T>
  /** Rendered once data is there. */
  children: (data: T) => ReactNode
  /** The page's own loading state; defaults to LoadingState. */
  loading?: ReactNode
  errorTitle?: string
  /** 1 when the error fills the page and so is its h1; 2 (a section) by default. */
  errorLevel?: 1 | 2
}

/**
 * Loading, error, empty or the data, for one TanStack Query result. Data on
 * screen stays when a background refetch fails (a short outage while the tab
 * was away): the error replaces the page only when nothing ever loaded.
 * A disabled query (`enabled: false`) that has nothing yet renders nothing:
 * it is not loading, so it must not spin forever.
 *
 * A retry keeps the error on screen with a waiting Try again, so the button
 * keeps a keyboard user's focus: TanStack Query clears the error as the
 * refetch starts, and the loading state in its place would drop the button.
 * When the retry brings data, the button goes, and focus moves to the page
 * (#main-content, as after a navigation) instead of falling to <body> (#110).
 */
export function QueryState<T>({
  query,
  children,
  loading,
  errorTitle,
  errorLevel,
  isEmpty,
  empty,
}: QueryStateProps<T>) {
  // The error being retried: query.error is null while the retry runs.
  // Kept in state, updated while rendering as React allows for a value
  // derived from props. errorUpdatedAt, which the retry keeps, ties it to its
  // query: when the key changes (the calendar's week), another query's error
  // must not stand for this one's.
  const [lastError, setLastError] = useState<{ error: unknown; at: number }>()
  if (query.error && query.error !== lastError?.error) {
    setLastError({ error: query.error, at: query.errorUpdatedAt })
  }
  const data = query.data
  const hasData = data !== undefined
  // A fetch that runs or waits for the network ("paused", when offline).
  const fetching = query.fetchStatus !== "idle"
  // A fetch of this query after its error on screen is a retry of it, not a
  // first load.
  const retrying =
    !hasData &&
    fetching &&
    lastError?.at === query.errorUpdatedAt &&
    query.errorUpdatedAt > 0
  const showsError = !hasData && (query.isError || retrying)

  // Whether the error, and so its Try again, has been on screen: the data
  // that replaces it settles focus, whether Try again or a refetch of its own
  // (back on the tab) brought it.
  const errorShown = useRef(false)
  useEffect(() => {
    if (showsError) errorShown.current = true
  }, [showsError])
  useEffect(() => {
    if (!hasData || !errorShown.current) return
    errorShown.current = false
    // Only focus that was lost with the button: if the user moved on while
    // the retry ran, focus stays where they put it.
    if (document.activeElement === document.body) {
      document.getElementById("main-content")?.focus()
    }
  }, [hasData])

  if (data === undefined) {
    if (showsError) {
      return (
        <ErrorState
          title={errorTitle}
          level={errorLevel}
          error={query.error ?? lastError?.error}
          onRetry={() => void query.refetch()}
          retrying={fetching}
        />
      )
    }
    if (!fetching) return null
    return loading ?? <LoadingState />
  }
  if (isEmpty?.(data)) return empty
  return children(data)
}
