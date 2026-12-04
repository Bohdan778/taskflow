import { createApiClient } from "@/lib/api/client"
import { tokenStore } from "@/lib/auth/token-store"
import { parseApiUrl } from "@/lib/env"

export { ApiError, NetworkError } from "@/lib/api/errors"
export type { components, paths } from "@/lib/api/schema"

/**
 * The app's API client. Base URL comes from VITE_API_URL; every request
 * carries the session's token, and a 401 for it ends the session.
 */
export const api = createApiClient(
  parseApiUrl(import.meta.env.VITE_API_URL),
  // Looked up on each call rather than captured once, so tests can stub it.
  (request) => fetch(request),
  {
    getToken: tokenStore.getToken,
    onUnauthorized(sentToken) {
      // A late 401 for an old token must not end a session started since.
      if (tokenStore.getToken() === sentToken) {
        tokenStore.clearToken("expired")
      }
    },
  }
)
