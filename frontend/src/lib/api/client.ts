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

export type ClientAuth = {
  getToken(): string | null
  /** Called when the server rejects a request with 401; gets the token it carried. */
  onUnauthorized(sentToken: string): void
}

/**
 * Adds the bearer token to every request and reports a 401 on a request that
 * carried one. A 401 without a token (a wrong password on the login form) is
 * left to the caller. A request that names its own token (a logout, #328)
 * keeps it and is not reported: the session's token may be another by then.
 */
function authMiddleware(auth: ClientAuth): Middleware {
  const sent = new WeakMap<Request, string>()
  return {
    onRequest({ request }) {
      if (request.headers.has("Authorization")) return undefined
      const token = auth.getToken()
      if (token === null) return undefined
      request.headers.set("Authorization", `Bearer ${token}`)
      sent.set(request, token)
      return request
    },
    onResponse({ request, response }) {
      const token = sent.get(request)
      if (response.status === 401 && token !== undefined) {
        auth.onUnauthorized(token)
      }
      return undefined
    },
  }
}

export function createApiClient(
  baseUrl: string,
  fetchImpl?: (input: Request) => Promise<Response>,
  auth?: ClientAuth
) {
  const client = createClient<paths>({ baseUrl, fetch: fetchImpl })
  client.use(throwOnError)
  // openapi-fetch runs onResponse in reverse order: registered last, this one
  // sees a 401 before throwOnError turns it into an exception.
  if (auth) client.use(authMiddleware(auth))
  return client
}

export type ApiClient = ReturnType<typeof createApiClient>
