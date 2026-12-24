import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"

import { api, type components } from "@/lib/api"
import { leaveTo } from "@/lib/leave-to"

export type GoogleCalendarStatus = components["schemas"]["GoogleCalendarStatus"]

export const googleCalendarQueryKey = ["google-calendar"] as const

function setStatus(queryClient: QueryClient, status: GoogleCalendarStatus) {
  queryClient.setQueryData<GoogleCalendarStatus>(googleCalendarQueryKey, status)
}

/** Whether the user's Google account is connected. */
export function useGoogleCalendar() {
  return useQuery({
    queryKey: googleCalendarQueryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/integrations/google-calendar", {
        signal,
      })
      return data!
    },
  })
}

/** Leaves for Google's consent page, which sends the browser back to
 * GoogleCalendarCallbackPage. */
export function useConnectGoogleCalendar() {
  return useMutation({
    mutationFn: async () => {
      const { data } = await api.POST(
        "/api/v1/integrations/google-calendar/authorize"
      )
      leaveTo(data!.url)
    },
  })
}

/**
 * Finishes connecting with what Google added to the address. A query, not a
 * mutation: the page has to send it by itself when it opens, and a code works
 * once. A query is sent once per key however often the page mounts (twice in
 * StrictMode), and nothing here makes it run again.
 */
export function useFinishGoogleCalendar(code: string, state: string) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: ["google-calendar-callback", code],
    queryFn: async () => {
      const { data } = await api.POST(
        "/api/v1/integrations/google-calendar/callback",
        { body: { code, state } }
      )
      setStatus(queryClient, data!)
      return data!
    },
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retryOnMount: false,
  })
}

/** Makes TaskFlow forget the Google account and give up its access. */
export function useDisconnectGoogleCalendar() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/api/v1/integrations/google-calendar")
    },
    onSuccess: () => {
      const before = queryClient.getQueryData<GoogleCalendarStatus>(
        googleCalendarQueryKey
      )
      if (before) {
        setStatus(queryClient, {
          ...before,
          status: null,
          email: null,
          connected_at: null,
          last_synced_at: null,
          last_error: null,
        })
      }
      void queryClient.invalidateQueries({ queryKey: googleCalendarQueryKey })
    },
  })
}
