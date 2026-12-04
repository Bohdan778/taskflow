import { QueryClient } from "@tanstack/react-query"

import { ApiError, NetworkError } from "@/lib/api/errors"

const MAX_RETRIES = 3

// Client errors that can pass later: a request timeout and a rate limit.
const RETRYABLE_CLIENT_STATUSES = new Set([408, 429])

/**
 * Retry only failures that can go away on their own: network errors, 5xx,
 * 408 and 429. Other 4xx will not change on retry, and any other error (a
 * non-JSON 2xx body, a bug in the query function, even one that throws a
 * TypeError) would fail the same way again.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_RETRIES) {
    return false
  }
  if (error instanceof ApiError) {
    return error.status >= 500 || RETRYABLE_CLIENT_STATUSES.has(error.status)
  }
  return error instanceof NetworkError
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: shouldRetry },
  },
})
