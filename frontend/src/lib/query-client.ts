import { QueryClient } from "@tanstack/react-query"

import { ApiError } from "@/lib/api/errors"

const MAX_RETRIES = 3

/** Retry network and 5xx failures; a 4xx will not change on retry. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return false
  }
  return failureCount < MAX_RETRIES
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: shouldRetry },
  },
})
