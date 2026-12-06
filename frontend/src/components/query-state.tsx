import type { UseQueryResult } from "@tanstack/react-query"
import type { ReactNode } from "react"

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
  if (query.data === undefined) {
    if (query.isError) {
      return (
        <ErrorState
          title={errorTitle}
          level={errorLevel}
          error={query.error}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      )
    }
    if (query.fetchStatus === "idle") return null
    return loading ?? <LoadingState />
  }
  if (isEmpty?.(query.data)) return empty
  return children(query.data)
}
