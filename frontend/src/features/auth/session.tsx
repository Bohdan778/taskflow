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

export function useLogout() {
  return useCallback(() => tokenStore.clearToken("logout"), [])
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
