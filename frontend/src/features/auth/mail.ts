import { useQuery } from "@tanstack/react-query"

import { api } from "@/lib/api"

export const mailStatusQueryKey = ["auth", "mail-status"] as const

/**
 * Whether the server sends emails (#208). Without them the app offers
 * neither Forgot password nor Send again, and does not ask to confirm the
 * address. It changes only with the server's configuration.
 */
export function useMailEnabled(options: { enabled?: boolean } = {}) {
  const query = useQuery({
    queryKey: mailStatusQueryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/auth/mail-status", { signal })
      return data!.enabled
    },
    staleTime: Infinity,
    enabled: options.enabled ?? true,
  })
  // Unknown or failed: offer nothing that would only fail.
  return query.data === true
}

/**
 * The token of an email's link, from the part after "#" (#208): the browser
 * sends that part to no server, so the token stays out of access logs.
 */
export function tokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token")
  return token ? token : null
}
