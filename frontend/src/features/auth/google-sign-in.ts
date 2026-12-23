import { useMutation, useQuery } from "@tanstack/react-query"

import { api, type components } from "@/lib/api"
import { leaveTo } from "@/lib/leave-to"

export const googleStatusQueryKey = ["auth", "google-status"] as const

/**
 * Whether the server signs in with Google (#209). Unknown or failed: no
 * Google button, as one would only fail.
 */
export function useGoogleSignInEnabled() {
  const query = useQuery({
    queryKey: googleStatusQueryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/auth/google/status", { signal })
      return data!.enabled
    },
    staleTime: Infinity,
  })
  return query.data === true
}

/** Signing in (or up) from the login and register pages, or adding Google
 * to the signed-in user from Settings. */
export type GooglePurpose = "login" | "link"

/** What this browser keeps while the user is on Google's page. */
export type PendingGoogleSignIn = {
  purpose: GooglePurpose
  /** The secret the server binds the sign-in to: a callback link made in
   * another browser, without it, signs nobody in here. */
  binding: string
  /** The in-app page to return to after logging in. */
  from?: string
}

export const GOOGLE_SIGN_IN_KEY = "taskflow.googleSignIn"

function storage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/** Kept for this tab only: the callback page opens in the same tab. */
function keep(pending: PendingGoogleSignIn) {
  storage()?.setItem(GOOGLE_SIGN_IN_KEY, JSON.stringify(pending))
}

/**
 * The sign-in this browser started, if any. Not removed here: a page that
 * mounts twice (StrictMode) must find it both times; finishGoogleSignIn
 * removes it.
 */
export function pendingGoogleSignIn(): PendingGoogleSignIn | null {
  try {
    const value: unknown = JSON.parse(
      storage()?.getItem(GOOGLE_SIGN_IN_KEY) ?? "null"
    )
    if (typeof value !== "object" || value === null) return null
    const { purpose, binding, from } = value as Record<string, unknown>
    if (
      (purpose !== "login" && purpose !== "link") ||
      typeof binding !== "string"
    ) {
      return null
    }
    return {
      purpose,
      binding,
      from: typeof from === "string" ? from : undefined,
    }
  } catch {
    return null
  }
}

export function forgetGoogleSignIn() {
  storage()?.removeItem(GOOGLE_SIGN_IN_KEY)
}

/**
 * Leaves for Google's page, which sends the browser back to
 * GoogleSignInCallbackPage (/login/google/callback).
 */
export function useStartGoogleSignIn(purpose: GooglePurpose) {
  return useMutation({
    mutationFn: async (
      options: {
        from?: string | null
        /** Adding from Settings with two-step login on (#395). */
        confirm?: components["schemas"]["MfaNewWayIn"]
      } = {}
    ) => {
      const { data } =
        purpose === "login"
          ? await api.POST("/api/v1/auth/google/authorize")
          : await api.POST(
              "/api/v1/auth/google/link/authorize",
              options.confirm ? { body: options.confirm } : {}
            )
      keep({
        purpose,
        binding: data!.binding,
        ...(options.from ? { from: options.from } : {}),
      })
      leaveTo(data!.url)
    },
  })
}
