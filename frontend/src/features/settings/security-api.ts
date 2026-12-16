import { useMutation, useQueryClient } from "@tanstack/react-query"

import { api, type components } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"

export type PasswordChange = components["schemas"]["PasswordChange"]

/**
 * POST /auth/change-password (#237). The server ends every session of the
 * user, this one too, and answers with a token for this device: it replaces
 * the old one, which no longer works. The same user's data stays cached and
 * loads again with the new token: a request under way with the old one got
 * a 401.
 */
export function useChangePassword() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: PasswordChange) => {
      const { data } = await api.POST("/api/v1/auth/change-password", { body })
      return data!.access_token
    },
    onSuccess: (token) => {
      tokenStore.renewToken(token)
      // Not awaited: the change is done, the page need not wait for it.
      void queryClient.invalidateQueries()
    },
  })
}

/**
 * POST /auth/logout-all (#237): every token of the user stops working, this
 * one too, so the app logs out here as well.
 */
export function useLogoutEverywhere() {
  return useMutation({
    mutationFn: async () => {
      await api.POST("/api/v1/auth/logout-all")
    },
    onSuccess: () => tokenStore.clearToken("logout"),
  })
}
