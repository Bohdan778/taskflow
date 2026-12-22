import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useSyncExternalStore } from "react"

import { api } from "@/lib/api"
import { tokenStore, type SessionState } from "@/lib/auth/token-store"

/** The current session; re-renders on login, logout and expiry. */
export function useSession(): SessionState {
  return useSyncExternalStore(tokenStore.subscribe, tokenStore.getState)
}

export const currentUserQueryKey = ["users", "me"] as const

/** The logged-in user. Call it only under RequireAuth, where a token exists. */
export function useCurrentUser() {
  return useQuery({
    queryKey: currentUserQueryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/users/me", { signal })
      return data!
    },
  })
}

/**
 * Logs out on this device: the app forgets the token at once, and
 * POST /auth/logout (#328) has the server refuse it too, so a copy of it left
 * somewhere stops working. The request carries the token itself, as the store
 * is already empty when it goes, and its outcome is not waited for: the user
 * is logged out here either way, and a token the server never heard about
 * still expires on its own.
 */
export function useLogout() {
  return useCallback(() => {
    const token = tokenStore.getToken()
    tokenStore.clearToken("logout")
    if (token === null) return
    const request = api.POST("/api/v1/auth/logout", {
      headers: { Authorization: `Bearer ${token}` },
    })
    request.catch(() => {
      // Logged out here already; see above.
    })
  }, [])
}

/**
 * Drops every cached query when the session changes, so the next user never
 * sees the previous one's data. Runs from the store's own notification, before
 * any page re-renders for the new session. Not for a renewed token of the same
 * session (a password change, #237): the data is the same user's, and
 * dropping it would unmount the page while its user loads again.
 */
export function SessionCacheReset() {
  const queryClient = useQueryClient()
  useEffect(() => {
    let token = tokenStore.getToken()
    return tokenStore.subscribe(() => {
      const next = tokenStore.getToken()
      if (next === token) return
      token = next
      if (next !== null && tokenStore.isRenewal(next)) return
      queryClient.removeQueries()
    })
  }, [queryClient])
  return null
}
