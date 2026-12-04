import createClient, { type Middleware } from "openapi-fetch"

import { toApiError } from "@/lib/api/errors"
import type { paths } from "@/lib/api/schema"

/** Turns every non-2xx response into a thrown ApiError, so callers only see data. */
const throwOnError: Middleware = {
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
