import { Link } from "react-router"

import { PagePlaceholder } from "@/components/page-placeholder"
import { buttonVariants } from "@/components/ui/button"

/**
 * Shown instead of React Router's developer error screen when a page throws
 * while rendering or in a loader. React Router already logs the error.
 */
export function RouteErrorPage() {
  return (
    <PagePlaceholder
      title="Something went wrong"
      description="This page failed to load. Try reloading it or go back to the dashboard."
    >
      <Link to="/" className={buttonVariants({ className: "self-start" })}>
        Go to dashboard
      </Link>
    </PagePlaceholder>
  )
}
