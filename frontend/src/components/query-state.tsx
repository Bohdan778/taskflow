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
 * The data a query has to show. Placeholder data of any kind (the last key's
 * data while the next key loads, as analytics has with keepPreviousData, or
 * a detail's copy from a list cache, as the project page has) stands in for
 * a first load only. Once this key's load has failed (errorUpdatedAt, which
 * a retry and a refetch on return keep), the reload would otherwise put the
 * placeholder back in place of the error, until it fails again (#152).
 */
export function shownData<T>(query: UseQueryResult<T>): T | undefined {
  return query.isPlaceholderData && query.errorUpdatedAt > 0
    ? undefined
    : query.data
}

export type ShownQuery<T> = {
  /** The data to show, as shownData gives it. */
  data: T | undefined
  /** Whether the error is shown: there is no data, and the load failed or
   * is being retried. */
  showsError: boolean
  /** The error to show, if showsError: the one being retried while
   * query.error is null. */
  error: unknown
  /** A fetch runs or waits for the network ("paused", when offline). */
  fetching: boolean
}

/**
 * What a query's view shows: its data, or its error, which stays through a
 * refetch of the same query (Try again, back on the tab, the app's own
 * retries of a 5xx). TanStack Query clears the error as that refetch starts,
 * and a loading state in its place would drop Try again and a keyboard
 * user's focus. A refetch of another query (a new key) loads as usual.
 * QueryState renders it; a view with its own markup (the task panel) uses
 * it directly.
 */
export function useShownQuery<T>(query: UseQueryResult<T>): ShownQuery<T> {
  // The error being retried: query.error is null while the retry runs.
  // Kept in state, updated while rendering as React allows for a value
  // derived from props. errorUpdatedAt, which the retry keeps, ties it to its
  // query: when the key changes (the calendar's week), another query's error
  // must not stand for this one's.
  const [lastError, setLastError] = useState<{ error: unknown; at: number }>()
  if (query.error && query.error !== lastError?.error) {
    setLastError({ error: query.error, at: query.errorUpdatedAt })
  }
  const data = shownData(query)
  const hasData = data !== undefined
  const fetching = query.fetchStatus !== "idle"
  // A fetch of this query after its error on screen is a retry of it, not a
  // first load.
  const retrying =
    !hasData &&
    fetching &&
    lastError?.at === query.errorUpdatedAt &&
    query.errorUpdatedAt > 0
  const showsError = !hasData && (query.isError || retrying)
  return {
    data,
    showsError,
    error: showsError ? (query.error ?? lastError?.error) : undefined,
    fetching,
  }
}

/**
 * Loading, error, empty or the data, for one TanStack Query result. Data on
 * screen stays when a background refetch fails (a short outage while the tab
 * was away): the error replaces the page only when nothing ever loaded.
 * A disabled query (`enabled: false`) that has nothing yet renders nothing:
 * it is not loading, so it must not spin forever.
 *
 * The error stays through a retry with a waiting Try again (useShownQuery),
 * and ErrorState announces how the retry went.
 * When the data comes, the error and its button go; if focus went with them,
 * it moves to the page (#main-content, as after a navigation) instead of
 * falling to <body>. Focus the user moved elsewhere stays there (#110).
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
  const { data, showsError, error, fetching } = useShownQuery(query)
  const hasData = data !== undefined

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
          error={error}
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
