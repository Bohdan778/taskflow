import { Link } from "react-router"

import { ErrorState } from "@/components/states"
import { buttonVariants } from "@/components/ui/button"

/**
 * Shown instead of React Router's developer error screen when a page throws
 * while rendering or in a loader: inside the app layout for logged-in pages,
 * on its own elsewhere. React Router already logs the error.
 */
export function RouteErrorPage() {
  return (
    <main className="flex flex-1 flex-col p-4 md:p-6">
      <ErrorState
        level={1}
        description="This page failed to load. Try reloading it or go back to the dashboard."
      >
        <Link to="/" className={buttonVariants()}>
          Go to dashboard
        </Link>
      </ErrorState>
    </main>
  )
}
