import { type Ref, type RefObject, useId, useRef } from "react"

import { QueryState } from "@/components/query-state"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import {
  DisconnectButton,
  useFocusAfterDisconnect,
} from "@/features/settings/disconnect-button"
import {
  googleCalendarQueryKey,
  type GoogleCalendarStatus,
  useConnectGoogleCalendar,
  useDisconnectGoogleCalendar,
  useGoogleCalendar,
} from "@/features/settings/google-calendar-api"
import { GoogleInBrowser } from "@/features/settings/google-in-browser"
import { describeError } from "@/lib/api/errors"
import { getMiniApp } from "@/lib/telegram/mini-app"

/** Connecting the user's Google account (#38), to which the server copies
 * the user's events (#39). */
export function GoogleCalendarCard() {
  const titleId = useId()
  const status = useGoogleCalendar()
  const focusConnectRef = useRef(false)

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          Google Calendar
        </CardTitle>
        <CardDescription>
          Connect your Google account and TaskFlow will copy your events to your
          Google Calendar, and keep the copies up to date when you change or
          delete an event here. Changes made in Google Calendar do not come back
          to TaskFlow.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <QueryState query={status} errorTitle="Could not load Google Calendar">
          {(data) =>
            data.status ? (
              <Connected status={data} focusConnectRef={focusConnectRef} />
            ) : data.available ? (
              <NotConnected focusConnectRef={focusConnectRef} />
            ) : (
              <p className="text-muted-foreground">
                Google Calendar is not set up on this server.
              </p>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  )
}

function NotConnected({
  focusConnectRef,
}: {
  focusConnectRef: RefObject<boolean>
}) {
  return (
    <ConnectGoogleCalendar ref={useFocusAfterDisconnect(focusConnectRef)} />
  )
}

/** The button that leaves for Google's consent page, and why it could not. */
export function ConnectGoogleCalendar({
  label = "Connect Google Calendar",
  inBrowser = "Connect",
  ref,
}: {
  label?: string
  /** The verb of the Mini App's button, which opens the browser. */
  inBrowser?: string
  ref?: Ref<HTMLButtonElement>
}) {
  const connect = useConnectGoogleCalendar()
  if (getMiniApp()) {
    return (
      <GoogleInBrowser
        ref={ref}
        label={`${inBrowser} in the browser`}
        queryKey={googleCalendarQueryKey}
      />
    )
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {connect.error && (
        <Alert variant="destructive">
          <AlertTitle>{describeError(connect.error)}</AlertTitle>
        </Alert>
      )}
      <Button
        ref={ref}
        onClick={() => connect.mutate()}
        disabled={connect.isPending}
        focusableWhenDisabled
      >
        {connect.isPending && (
          <Spinner data-icon="inline-start" aria-hidden="true" />
        )}
        {label}
      </Button>
    </div>
  )
}

function Connected({
  status,
  focusConnectRef,
}: {
  status: GoogleCalendarStatus
  focusConnectRef: RefObject<boolean>
}) {
  const disconnect = useDisconnectGoogleCalendar()
  const broken = status.status === "reconnect_required"
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 break-words">
          {broken
            ? `TaskFlow no longer has access to ${status.email ?? "your Google account"}. Reconnect to give it back.`
            : status.email
              ? `Connected as ${status.email}`
              : "Connected"}
        </p>
        <div className="flex flex-wrap items-start gap-2">
          {broken && (
            <ConnectGoogleCalendar label="Reconnect" inBrowser="Reconnect" />
          )}
          <DisconnectButton
            service="Google Calendar"
            description="TaskFlow will forget your Google account and give up its access to your calendar. Events already copied stay in Google Calendar. You can connect again at any time."
            disconnect={disconnect}
            focusConnectRef={focusConnectRef}
          />
        </div>
      </div>
      {!broken && status.last_error && (
        <Alert>
          <AlertTitle>
            Some events could not be copied to Google Calendar
          </AlertTitle>
          <AlertDescription>
            TaskFlow keeps trying while Google is unavailable. An event Google
            refuses is copied again the next time you change it.
          </AlertDescription>
        </Alert>
      )}
    </>
  )
}
