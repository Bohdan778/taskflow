import { Navigate, Outlet, useLocation } from "react-router"

import { MiniAppLogin } from "@/features/auth/mini-app-login"
import { useSession } from "@/features/auth/session"
import { getMiniApp } from "@/lib/telegram/mini-app"

/** Router state that RequireAuth leaves for the login page. */
export type RedirectState = {
  from: string
  /** The session ended on that page because the server rejected the token. */
  expired?: true
}

/**
 * The in-app path to return to after login, or null. The state comes from
 * RequireAuth, but history state can be set by anyone: accept only a path on
 * this origin, never "//host" or "/\host", which browsers treat as another host.
 */
export function safeFrom(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("from" in state)) {
    return null
  }
  const { from } = state as { from: unknown }
  if (typeof from !== "string" || !/^\/(?![/\\])/.test(from)) {
    return null
  }
  return from
}

/**
 * Wraps /login and /register. Once there is a token (the form just logged in,
 * or the user was already logged in) it sends the user on: back to the page
 * that asked for login, or to the dashboard. Inside Telegram the forms give
 * way to a sign-in with the Telegram account (#204).
 */
export function GuestOnly() {
  const { token } = useSession()
  const location = useLocation()
  if (token !== null) {
    return <Navigate to={safeFrom(location.state) ?? "/"} replace />
  }
  const app = getMiniApp()
  return app ? <MiniAppLogin app={app} /> : <Outlet />
}
