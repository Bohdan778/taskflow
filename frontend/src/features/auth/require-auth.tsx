import { Navigate, Outlet, useLocation } from "react-router"

import { PagePlaceholder } from "@/components/page-placeholder"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { RedirectState } from "@/features/auth/guest-only"
import { useCurrentUser, useLogout, useSession } from "@/features/auth/session"

/**
 * Wraps every route that needs a login. Without a token it sends the user to
 * /login and remembers where they were going. With one, it checks the token
 * by loading the current user before showing the page; a 401 there ends the
 * session (see @/lib/api), which brings the user back here without a token.
 */
export function RequireAuth() {
  const { token } = useSession()
  const location = useLocation()
  if (token === null) {
    const state: RedirectState = {
      from: location.pathname + location.search + location.hash,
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
