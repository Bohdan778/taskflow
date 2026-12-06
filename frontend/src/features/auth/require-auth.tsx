import { useState } from "react"
import { Navigate, Outlet, useLocation } from "react-router"

import { ErrorState, LoadingState } from "@/components/states"
import { Button } from "@/components/ui/button"
import type { RedirectState } from "@/features/auth/guest-only"
import { useCurrentUser, useLogout, useSession } from "@/features/auth/session"

/**
 * Wraps every route that needs a login. Without a token it sends the user to
 * /login and remembers where they were going, so login brings them back.
 * Not when they logged out from this page: the next login, maybe by someone
 * else on a shared computer, starts on the dashboard. With a token, it checks
 * it by loading the current user before showing the page; a 401 there ends
 * the session (see @/lib/api), which brings the user back here without one.
 */
export function RequireAuth() {
  const { token, endedBy } = useSession()
  const location = useLocation()
  // RequireAuth stays mounted while a session ends under it; a page opened
  // while logged out mounts it anew. So this tells "the session ended here"
  // apart from "opened a link later".
  const [openedInSession] = useState(token !== null)
  if (token === null) {
    const endedHere = openedInSession ? endedBy : null
    const state: RedirectState | undefined =
      endedHere === "logout"
        ? undefined
        : {
            from: location.pathname + location.search + location.hash,
            // The notice belongs to this redirect, not to the rest of the tab.
            ...(endedHere === "expired" && { expired: true }),
          }
    return <Navigate to="/login" replace state={state} />
  }
  return <SessionGate />
}

function SessionGate() {
  const user = useCurrentUser()
  const logout = useLogout()

  if (user.isPending) {
    return <LoadingState label="Loading your account…" className="min-h-svh" />
  }
  // Only when the user never loaded: a failed background refetch (a short
  // outage while the tab was in the background) must not replace an open page.
  // A real 401 still ends the session through @/lib/api.
  if (user.isError && user.data === undefined) {
    return (
      <main className="flex min-h-svh flex-col p-4 md:p-6">
        <ErrorState
          level={1}
          title="Could not load your account"
          error={user.error}
          onRetry={() => void user.refetch()}
          retrying={user.isFetching}
        >
          <Button variant="outline" onClick={logout}>
            Log out
          </Button>
        </ErrorState>
      </main>
    )
  }
  return <Outlet />
}
