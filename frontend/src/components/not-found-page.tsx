import { FileQuestionIcon } from "lucide-react"
import { Link } from "react-router"

import { EmptyState } from "@/components/states"
import { buttonVariants } from "@/components/ui/button"

export function NotFoundPage() {
  return (
    <main className="flex min-h-svh flex-col p-4 md:p-6">
      <EmptyState
        level={1}
        icon={FileQuestionIcon}
        title="Page not found"
        description="This page does not exist or was moved."
      >
        <Link to="/" className={buttonVariants()}>
          Go to dashboard
        </Link>
      </EmptyState>
    </main>
  )
}
