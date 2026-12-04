import createClient, { type Middleware } from "openapi-fetch"

import { NetworkError, toApiError } from "@/lib/api/errors"
import type { paths } from "@/lib/api/schema"

/**
 * Turns every non-2xx response into a thrown ApiError and a failed fetch into
 * a NetworkError, so callers only see data and retries can tell the two apart.
 */
const throwOnError: Middleware = {
  onError({ error }) {
    // A cancelled request is not a network failure: TanStack Query handles it.
    if (error instanceof DOMException && error.name === "AbortError") {
      return undefined
    }
    return new NetworkError(error)
  },
  async onResponse({ response }) {
    if (response.ok) return undefined
    let body: unknown = null
    try {
      body = await response.clone().json()
    } catch {
      // Not JSON (e.g. an HTML page from a proxy): keep the status only.
    }
    throw toApiError(response.status, body)
  },
}

export function createApiClient(
  baseUrl: string,
  fetchImpl?: (input: Request) => Promise<Response>
) {
  const client = createClient<paths>({ baseUrl, fetch: fetchImpl })
  client.use(throwOnError)
  return client
}

export type ApiClient = ReturnType<typeof createApiClient>
