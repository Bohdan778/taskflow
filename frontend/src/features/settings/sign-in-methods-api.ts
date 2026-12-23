import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, type components } from "@/lib/api"

export type SignInMethods = components["schemas"]["SignInMethods"]

export const signInMethodsQueryKey = ["auth", "sign-in-methods"] as const

/** Whether the user has a password, and the Google account that signs
 * them in (#209). */
export function useSignInMethods() {
  return useQuery({
    queryKey: signInMethodsQueryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/auth/sign-in-methods", {
        signal,
      })
      return data!
    },
  })
}

/** Stops the Google account from signing in; refused without a password. */
export function useRemoveGoogle() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/api/v1/auth/google/link")
    },
    onSuccess: () => {
      queryClient.setQueryData<SignInMethods>(
        signInMethodsQueryKey,
        (before) => (before ? { ...before, google: null } : before)
      )
      void queryClient.invalidateQueries({ queryKey: signInMethodsQueryKey })
    },
  })
}

/** A first password for a user who signs in with Google only. Sessions
 * stay, so this device keeps its token. */
export function useSetPassword() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (new_password: string) => {
      await api.POST("/api/v1/auth/set-password", { body: { new_password } })
    },
    onSuccess: () => {
      queryClient.setQueryData<SignInMethods>(
        signInMethodsQueryKey,
        (before) => (before ? { ...before, password: true } : before)
      )
      void queryClient.invalidateQueries({ queryKey: signInMethodsQueryKey })
    },
  })
}
