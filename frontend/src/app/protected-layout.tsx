import { LogOutIcon } from "lucide-react"
import { Link, Outlet } from "react-router"

import { Button } from "@/components/ui/button"
import { useCurrentUser, useLogout } from "@/features/auth/session"

/**
 * A minimal frame for logged-in pages: who is logged in and a way out.
 * The full layout with navigation replaces it in #16.
 */
export function ProtectedLayout() {
  const { data: user } = useCurrentUser()
  const logout = useLogout()

  return (
    <div className="flex min-h-svh flex-col">
      <header className="flex items-center justify-between gap-4 border-b px-6 py-3">
        <Link to="/" className="font-semibold tracking-tight">
          TaskFlow
        </Link>
        <div className="flex min-w-0 items-center gap-3">
          <span className="truncate text-sm text-muted-foreground">
            {user?.email}
          </span>
          <Button variant="ghost" onClick={logout}>
            <LogOutIcon data-icon="inline-start" />
            Log out
          </Button>
        </div>
      </header>
      <Outlet />
    </div>
  )
}
