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

/** A one-time link to the bot (POST /telegram/link-token). */
export function useCreateTelegramLink() {
  return useMutation({
    mutationFn: async () => {
      const { data } = await api.POST("/api/v1/telegram/link-token")
      return data!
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
