import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, type components } from "@/lib/api"

export type AIProviderStatus = components["schemas"]["AIProviderStatus"]
export type AIProviderName = AIProviderStatus["provider"]

export const aiProvidersQueryKey = ["ai-providers"] as const

/** The AI providers the assistant can use, and whether the user saved a key
 * for each (#33). The server never sends a key back, only its last
 * characters. */
export function useAiProviders() {
  return useQuery({
    queryKey: aiProvidersQueryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/ai/providers", { signal })
      return data!
    },
  })
}

function useReplaceStatus() {
  const queryClient = useQueryClient()
  return (status: AIProviderStatus) =>
    queryClient.setQueryData<AIProviderStatus[]>(aiProvidersQueryKey, (list) =>
      list?.map((p) => (p.provider === status.provider ? status : p))
    )
}

/** Saves the user's own key, after the server has checked it with the
 * provider. A refused key is not saved. */
export function useSaveAiKey(provider: AIProviderName) {
  const replace = useReplaceStatus()
  return useMutation({
    mutationFn: async (apiKey: string) => {
      const { data } = await api.PUT("/api/v1/ai/providers/{provider}", {
        params: { path: { provider } },
        body: { api_key: apiKey },
      })
      return data!
    },
    onSuccess: replace,
  })
}

/** Makes the server forget the user's key. */
export function useDeleteAiKey(provider: AIProviderName) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/api/v1/ai/providers/{provider}", {
        params: { path: { provider } },
      })
    },
    onSuccess: () => {
      queryClient.setQueryData<AIProviderStatus[]>(
        aiProvidersQueryKey,
        (list) =>
          list?.map((p) =>
            p.provider === provider
              ? { ...p, connected: false, key_hint: null, updated_at: null }
              : p
          )
      )
      void queryClient.invalidateQueries({ queryKey: aiProvidersQueryKey })
    },
  })
}
