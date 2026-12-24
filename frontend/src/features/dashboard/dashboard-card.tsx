import { useId, type ReactNode } from "react"
import { Link } from "react-router"

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "cn"

type DashboardCardProps = {
  /** The block's h2; it names the region. */
  title: string
  description?: ReactNode
  /** A link to the block's own page, at the top right. */
  action?: ReactNode
  className?: string
  children: ReactNode
}

/** One block of the dashboard: a region named by its h2. */
export function DashboardCard({
  title,
  description,
  action,
  className,
  children,
}: DashboardCardProps) {
  const id = useId()
  return (
    <Card
      role="region"
      aria-labelledby={id}
      className={cn(
        "rounded-2xl ring-border [--card-spacing:--spacing(5)]",
        className
      )}
    >
      <CardHeader>
        <CardTitle className="text-base font-semibold">
          <h2 id={id}>{title}</h2>
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">{children}</CardContent>
    </Card>
  )
}

/** The block's link to its page, e.g. "Open board". */
export function CardLink({ to, children }: { to: string; children: string }) {
  return (
    <Link
      to={to}
      className={buttonVariants({
        variant: "link",
        size: "sm",
        className: "touch-area",
      })}
    >
      {children}
    </Link>
  )
}

/**
 * A line in a block's list: a time or date on the left, then the title,
 * and a short tag such as "Now" at the end.
 */
export function ItemRow({
  to,
  meta,
  title,
  tag,
  className,
}: {
  to: string
  meta?: ReactNode
  title: string
  tag?: string
  className?: string
}) {
  return (
    <li>
      <Link
        to={to}
        className={cn(
          "flex min-h-11 items-center gap-3 rounded-lg px-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          className
        )}
      >
        {meta && (
          <span className="w-28 shrink-0 text-muted-foreground tabular-nums">
            {meta}
          </span>
        )}
        <span className="min-w-0 truncate">{title}</span>
        {tag && (
          <span className="ml-auto shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
            {tag}
          </span>
        )}
      </Link>
    </li>
  )
}

/** "N more …" under a list cut at the server's limit. */
export function MoreLink({
  hidden,
  to,
  what,
}: {
  hidden: number
  to: string
  what: string
}) {
  if (hidden <= 0) return null
  return (
    <Link
      to={to}
      className={cn(
        buttonVariants({ variant: "link", size: "sm" }),
        "self-start px-2"
      )}
    >
      {`${hidden} more ${what}`}
    </Link>
  )
}

/** A block's message when it has nothing to list. */
export function Nothing({ children }: { children: string }) {
  return <p className="px-2 text-sm text-muted-foreground">{children}</p>
}
