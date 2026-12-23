import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, type components } from "@/lib/api"

export type TelegramStatus = components["schemas"]["TelegramStatus"]
export type TelegramLink = components["schemas"]["TelegramLink"]

export const telegramKey = ["telegram"] as const

/** How often the card asks whether the bot has linked the account yet. */
export const LINK_POLL_MS = 3000

/**
 * Whether the user's Telegram is linked (GET /telegram). While a link is
 * out (`waiting`), it is asked again every few seconds: the account is
 * linked in Telegram, by the bot, not on this page.
 */
export function useTelegramStatus({ waiting }: { waiting: boolean }) {
  return useQuery({
    queryKey: telegramKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/telegram", { signal })
      return data!
    },
    refetchInterval: (query) =>
      waiting && !query.state.data?.linked ? LINK_POLL_MS : false,
  })
}

/**
 * A link and when it stops working, on performance.now(): the monotonic
 * clock setTimeout also runs on, which setting the system clock (NTP
 * correcting one that ran ahead) does not move. Its lifetime is
 * counted from when it was asked for (the server's lifetime starts before it
 * answers, so the card never outlives the token), not the server's
 * expires_at, which a clock that is off would read wrong (#158).
 */
export type ActiveLink = TelegramLink & { deadline: number }

/** A one-time link to the bot, for the user's password (#401). */
export function useCreateTelegramLink() {
  return useMutation({
    // Not the default 5 minutes: the cache would keep the password.
    gcTime: 0,
    mutationFn: async (password: string): Promise<ActiveLink> => {
      const askedAt = performance.now()
      const { data } = await api.POST("/api/v1/telegram/link-token", {
        body: { password },
      })
      return { ...data!, deadline: askedAt + data!.expires_in * 1000 }
    },
  })
}

/** Unlink the user's Telegram (DELETE /telegram). */
export function useUnlinkTelegram() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/api/v1/telegram")
    },
    onSuccess: () => {
      queryClient.setQueryData<TelegramStatus>(telegramKey, (status) =>
        status
          ? { ...status, linked: false, username: null, linked_at: null }
          : status
      )
      void queryClient.invalidateQueries({ queryKey: telegramKey })
    },
  })
}
