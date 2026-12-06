import { cn } from "cn"
import { CircleAlertIcon, type LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { describeError } from "@/lib/api/errors"

/*
 * The shared loading, empty and error states (spec, appendix B). Each fills
 * the space it is given, so a page can use one for the whole page or for a
 * single section. For a TanStack Query result, QueryState picks among them.
 */

type LoadingStateProps = {
  label?: string
  /** The page's own skeleton; without one, a spinner with the label. */
  children?: ReactNode
  className?: string
}

export function LoadingState({
  label = "Loading…",
  children,
  className,
}: LoadingStateProps) {
  return (
    <div
      role="status"
      className={cn(
        children
          ? "flex flex-1 flex-col gap-2"
          : "flex flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground",
        className
      )}
    >
      {children ? (
        <>
          {children}
          <span className="sr-only">{label}</span>
        </>
      ) : (
        <>
          {/* The region above is the status; the spinner is decoration. */}
          <Spinner role={undefined} aria-hidden="true" aria-label={undefined} />
          <span>{label}</span>
        </>
      )}
    </div>
  )
}

type HeadingLevel = 1 | 2

/** A state that fills the whole page is that page's h1; in a section, h2. */
function StateTitle({
  level,
  children,
}: {
  level: HeadingLevel
  children: string
}) {
  const Heading = level === 1 ? "h1" : "h2"
  return (
    <EmptyTitle>
      <Heading>{children}</Heading>
    </EmptyTitle>
  )
}

type EmptyStateProps = {
  icon?: LucideIcon
  title: string
  level?: HeadingLevel
  description?: ReactNode
  /** The next step, e.g. a button that creates the first item. */
  children?: ReactNode
  className?: string
}

export function EmptyState({
  icon: Icon,
  title,
  level = 2,
  description,
  children,
  className,
}: EmptyStateProps) {
  return (
    <Empty className={className}>
      <EmptyHeader>
        {Icon && (
          <EmptyMedia variant="icon">
            <Icon aria-hidden="true" />
          </EmptyMedia>
        )}
        <StateTitle level={level}>{title}</StateTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  )
}

type ErrorStateProps = {
  title?: string
  level?: HeadingLevel
  /** What failed; its message is shown unless `description` is given. */
  error?: unknown
  description?: ReactNode
  onRetry?: () => void
  /** True while the retry runs: the button waits instead of firing twice. */
  retrying?: boolean
  /** More actions next to Try again. */
  children?: ReactNode
  className?: string
}

export function ErrorState({
  title = "Something went wrong",
  level = 2,
  error,
  description,
  onRetry,
  retrying = false,
  children,
  className,
}: ErrorStateProps) {
  return (
    <Empty role="alert" className={className}>
      <EmptyHeader>
        <EmptyMedia variant="icon" className="text-destructive">
          <CircleAlertIcon aria-hidden="true" />
        </EmptyMedia>
        <StateTitle level={level}>{title}</StateTitle>
        <EmptyDescription>
          {description ?? describeError(error)}
        </EmptyDescription>
      </EmptyHeader>
      {(onRetry || children) && (
        <EmptyContent className="flex-row flex-wrap justify-center">
          {onRetry && (
            // focusableWhenDisabled: aria-disabled instead of disabled, so a
            // keyboard user's focus stays on the button while the retry runs.
            <Button onClick={onRetry} disabled={retrying} focusableWhenDisabled>
              {retrying && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Try again
            </Button>
          )}
          {children}
        </EmptyContent>
      )}
    </Empty>
  )
}
