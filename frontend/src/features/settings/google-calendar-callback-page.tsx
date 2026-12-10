import { Link, Navigate, useSearchParams } from "react-router"

import { LoadingState } from "@/components/states"
import { Alert, AlertTitle } from "@/components/ui/alert"
import { buttonVariants } from "@/components/ui/button"
import { useFinishGoogleCalendar } from "@/features/settings/google-calendar-api"
import { ConnectGoogleCalendar } from "@/features/settings/google-calendar-card"
import { describeError } from "@/lib/api/errors"
import { cn } from "cn"

/**
 * Where Google sends the browser back to (GOOGLE_REDIRECT_URI), with a code,
 * or with an error when the user cancelled. The page passes the code on with
 * the user's own login, so that only the user who started can finish.
 */
export function GoogleCalendarCallbackPage() {
  const [params] = useSearchParams()
  const code = params.get("code")
  const state = params.get("state")
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 md:p-6">
      <h1 className="text-2xl font-semibold tracking-tight">Google Calendar</h1>
      {code && state ? (
        <Finish code={code} state={state} />
      ) : (
        <Failed message="Google Calendar was not connected." />
      )}
    </main>
  )
}

function Finish({ code, state }: { code: string; state: string }) {
  const finish = useFinishGoogleCalendar(code, state)
  if (finish.isSuccess) return <Navigate to="/settings" replace />
  if (finish.isError) return <Failed message={describeError(finish.error)} />
  return <LoadingState label="Connecting Google Calendar…" />
}

function Failed({ message }: { message: string }) {
  return (
    <>
      <Alert variant="destructive" className="max-w-2xl">
        <AlertTitle>{message}</AlertTitle>
      </Alert>
      <div className="flex flex-wrap items-start gap-2">
        <ConnectGoogleCalendar />
        <Link
          to="/settings"
          className={cn(buttonVariants({ variant: "outline" }))}
        >
          Back to Settings
        </Link>
      </div>
    </>
  )
}
