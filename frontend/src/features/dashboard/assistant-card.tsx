import { cn } from "cn"
import { BotIcon } from "lucide-react"
import { Link } from "react-router"

import { buttonVariants } from "@/components/ui/button"
import { DashboardCard } from "@/features/dashboard/dashboard-card"

/** The way to the assistant; a stub until Phase 5 (#33–#37). */
export function AssistantCard() {
  return (
    <DashboardCard title="AI Assistant">
      <p className="text-sm text-muted-foreground">
        Coming soon: ask about your tasks and plan your day.
      </p>
      <Link
        to="/assistant"
        className={cn(buttonVariants({ variant: "outline" }), "self-start")}
      >
        <BotIcon data-icon="inline-start" aria-hidden="true" />
        Open assistant
      </Link>
    </DashboardCard>
  )
}
