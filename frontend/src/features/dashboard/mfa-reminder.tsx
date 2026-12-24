import { ShieldCheckIcon } from "lucide-react"
import { useId } from "react"
import { Link } from "react-router"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import {
  TWO_FACTOR_ANCHOR,
  useDismissMfaReminder,
  useMfaStatus,
} from "@/features/settings/mfa-api"

/**
 * A hint at the top of the Dashboard to turn on two-step login (#404),
 * while the server says to show it: off, can be set up, not closed in the
 * last 30 days. Not now closes it on the server, so on every device; the
 * hint in Settings stays. Nothing else depends on it.
 */
export function MfaReminder() {
  const titleId = useId()
  const status = useMfaStatus()
  const dismiss = useDismissMfaReminder()

  if (!status.data?.reminder) return null

  return (
    <Card
      role="region"
      aria-labelledby={titleId}
      className="flex-row flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl px-5 ring-border"
    >
      <ShieldCheckIcon
        aria-hidden="true"
        className="size-5 shrink-0 text-primary"
      />
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <h2 id={titleId} className="text-base font-semibold">
          Protect your account with two-step login
        </h2>
        <p className="text-sm text-muted-foreground">
          With it on, a stolen or leaked password alone cannot open your
          account: logging in also asks for a code from an app on your phone. It
          is optional.
        </p>
        {dismiss.isError && (
          <p role="alert" className="text-sm text-destructive">
            Could not close the reminder. Try again.
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Link
          to={`/settings#${TWO_FACTOR_ANCHOR}`}
          className={buttonVariants({ size: "sm" })}
        >
          Turn on in Settings
        </Link>
        <Button
          variant="ghost"
          size="sm"
          disabled={dismiss.isPending}
          onClick={() =>
            dismiss.mutate(undefined, {
              // The button goes with the card: focus back to the page,
              // not lost on <body>.
              onSuccess: () =>
                document
                  .getElementById("main-content")
                  ?.focus({ preventScroll: true }),
            })
          }
        >
          {dismiss.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          Not now
        </Button>
      </div>
    </Card>
  )
}
