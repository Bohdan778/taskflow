import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, type components } from "@/lib/api"

export type MfaStatus = components["schemas"]["MfaStatus"]
export type MfaSetup = components["schemas"]["MfaSetup"]
/** The password, or a code of the app or a backup code: exactly one. */
export type MfaConfirm = { password: string } | { code: string }

export const mfaQueryKey = ["auth", "mfa"] as const

/** The id of the Two-step login card in Settings: /settings#two-factor
 * leads to its Turn on button (#404). */
export const TWO_FACTOR_ANCHOR = "two-factor"

/** Whether two-step login is on (#210), and how many backup codes are left. */
export function useMfaStatus() {
  return useQuery({
    queryKey: mfaQueryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/auth/mfa", { signal })
      return data!
    },
  })
}

/** A new secret for the app, given the password. Nothing changes at login
 * until a code of the app turns it on. */
export function useStartMfaSetup() {
  return useMutation({
    mutationFn: async (password: string) => {
      const { data } = await api.POST("/api/v1/auth/mfa/setup", {
        body: { password },
      })
      return data!
    },
  })
}

/** Turns two-step login on with a code of the app; gives the backup codes. */
export function useEnableMfa() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (code: string) => {
      const { data } = await api.POST("/api/v1/auth/mfa/enable", {
        body: { code },
      })
      return data!.backup_codes
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: mfaQueryKey }),
  })
}

/** New backup codes; the old ones stop working. */
export function useNewBackupCodes() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: MfaConfirm) => {
      const { data } = await api.POST("/api/v1/auth/mfa/backup-codes", { body })
      return data!.backup_codes
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: mfaQueryKey }),
  })
}

/** Turns two-step login off. */
export function useDisableMfa() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: MfaConfirm) => {
      await api.POST("/api/v1/auth/mfa/disable", { body })
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: mfaQueryKey }),
  })
}

/** Closes the reminder to turn two-step login on (#404) for 30 days, on
 * every device; it goes from the page at once. */
export function useDismissMfaReminder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.POST("/api/v1/auth/mfa/reminder/dismiss")
    },
    onSuccess: () => {
      queryClient.setQueryData<MfaStatus>(
        mfaQueryKey,
        (status) => status && { ...status, reminder: false }
      )
      void queryClient.invalidateQueries({ queryKey: mfaQueryKey })
    },
  })
}
