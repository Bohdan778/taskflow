import { useState } from "react"
import { Navigate, Outlet, useLocation } from "react-router"

import { PagePlaceholder } from "@/components/page-placeholder"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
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
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    )
  }
  // Only when the user never loaded: a failed background refetch (a short
  // outage while the tab was in the background) must not replace an open page.
  // A real 401 still ends the session through @/lib/api.
  if (user.isError && user.data === undefined) {
    return (
      <PagePlaceholder
        title="Could not load your account"
        description={user.error.message}
      >
        <div className="flex gap-2">
          <Button onClick={() => void user.refetch()}>Try again</Button>
          <Button variant="outline" onClick={logout}>
            Log out
          </Button>
        </div>
      </PagePlaceholder>
    )
  }
  return <Outlet />
}
