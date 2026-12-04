import { Link } from "react-router"

import { PagePlaceholder } from "@/components/page-placeholder"
import { buttonVariants } from "@/components/ui/button"

export function NotFoundPage() {
  return (
    <PagePlaceholder
      title="Page not found"
      description="This page does not exist or was moved."
    >
      <Link to="/" className={buttonVariants({ className: "self-start" })}>
        Go to dashboard
      </Link>
    </PagePlaceholder>
  )
}
