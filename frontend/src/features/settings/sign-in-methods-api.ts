import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { creationOptions, registrationJson } from "@/features/auth/passkeys"
import type { MfaConfirm } from "@/features/settings/mfa-api"
import { api, type components } from "@/lib/api"

export type SignInMethods = components["schemas"]["SignInMethods"]
export type Passkey = components["schemas"]["PasskeyRead"]

export const signInMethodsQueryKey = ["auth", "sign-in-methods"] as const

/** Whether the user has a password, the Google account that signs them
 * in (#209), and their passkeys (#211). */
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

/**
 * Adds a passkey (#211): the server's options, the browser's dialog, and the
 * passkey it made, under `name`. With two-step login on, the options take
 * `confirm`, the password or a code (#395). Gives null when the user closed
 * the dialog. The browser's errors (an InvalidStateError when this device
 * has one of the account's passkeys already) reach onError as DOMExceptions.
 */
export function useAddPasskey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      name,
      confirm,
    }: {
      name: string
      confirm?: MfaConfirm
    }): Promise<Passkey | null> => {
      const { data: started } = await api.POST(
        "/api/v1/auth/passkeys/register/options",
        confirm ? { body: confirm } : {}
      )
      let credential: Credential | null
      try {
        credential = await navigator.credentials.create({
          publicKey: creationOptions(started!.options),
        })
      } catch (error) {
        if (error instanceof DOMException && error.name === "NotAllowedError") {
          return null
        }
        throw error
      }
      if (!(credential instanceof PublicKeyCredential)) return null
      const { data } = await api.POST("/api/v1/auth/passkeys/register", {
        body: {
          ceremony: started!.ceremony,
          credential: registrationJson(credential),
          name: name.trim() || null,
        },
      })
      return data!
    },
    onSuccess: (added) => {
      if (!added) return
      queryClient.setQueryData<SignInMethods>(
        signInMethodsQueryKey,
        (before) =>
          before ? { ...before, passkeys: [...before.passkeys, added] } : before
      )
      void queryClient.invalidateQueries({ queryKey: signInMethodsQueryKey })
    },
  })
}

/** Stops a passkey from signing in; refused while it is the only way in. */
export function useRemovePasskey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: number) => {
      await api.DELETE("/api/v1/auth/passkeys/{passkey_id}", {
        params: { path: { passkey_id: id } },
      })
      return id
    },
    onSuccess: (id) => {
      queryClient.setQueryData<SignInMethods>(
        signInMethodsQueryKey,
        (before) =>
          before
            ? {
                ...before,
                passkeys: before.passkeys.filter((p) => p.id !== id),
              }
            : before
      )
      void queryClient.invalidateQueries({ queryKey: signInMethodsQueryKey })
    },
  })
}
