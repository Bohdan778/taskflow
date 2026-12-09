import { ExternalLinkIcon, SendIcon } from "lucide-react"
import { type RefObject, useEffect, useId, useRef, useState } from "react"

import { QueryState } from "@/components/query-state"
import { Alert, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import {
  type TelegramLink,
  type TelegramStatus,
  useCreateTelegramLink,
  useTelegramStatus,
  useUnlinkTelegram,
} from "@/features/settings/telegram-api"
import { describeError } from "@/lib/api/errors"

/**
 * A link and when it stops working, on performance.now(): the monotonic
 * clock setTimeout also runs on, which setting the system clock (NTP
 * correcting one that ran ahead) does not move. Its lifetime is
 * counted from when it was asked for (the server's lifetime starts before it
 * answers, so the card never outlives the token), not the server's
 * expires_at, which a clock that is off would read wrong (#158).
 */
type ActiveLink = TelegramLink & { deadline: number }

/** "N minutes" left until `deadline`, at least 1. */
function minutesLeft(deadline: number): string {
  const minutes = Math.max(
    1,
    Math.ceil((deadline - performance.now()) / 60_000)
  )
  return minutes === 1 ? "1 minute" : `${minutes} minutes`
}

/**
 * Linking the user's Telegram (#30). Connect Telegram asks for a one-time
 * link to the bot; the user opens it, presses Start, and the bot links the
 * account. Meanwhile the card asks for the status every few seconds and
 * shows the account once it is linked. The link is dropped when it expires.
 */
export function TelegramCard() {
  const titleId = useId()
  const [link, setLink] = useState<ActiveLink | null>(null)
  const [expired, setExpired] = useState(false)
  const status = useTelegramStatus({ waiting: link !== null })
  const create = useCreateTelegramLink()
  // Set when Disconnect is confirmed: the Connect button that replaces the
  // Disconnect one takes focus, which would otherwise fall to <body>.
  const focusConnectRef = useRef(false)

  // The bot linked the account: the link has done its work.
  if (link && status.data?.linked) setLink(null)

  useEffect(() => {
    if (!link) return
    const timer = setTimeout(
      () => {
        setLink(null)
        setExpired(true)
      },
      Math.max(0, link.deadline - performance.now())
    )
    return () => clearTimeout(timer)
  }, [link])

  const connect = () => {
    setExpired(false)
    const askedAt = performance.now()
    create.mutate(undefined, {
      onSuccess: (data) =>
        setLink({ ...data, deadline: askedAt + data.expires_in * 1000 }),
    })
  }

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          Telegram
        </CardTitle>
        <CardDescription>
          Use TaskFlow from Telegram: your tasks, plans and reminders in a chat
          with the TaskFlow bot.
        </CardDescription>
      </CardHeader>
      {/* Polite: the account is linked in Telegram, not on this page, and a
          screen reader is told when the card changes. */}
      <CardContent className="flex flex-col gap-3" aria-live="polite">
        <QueryState query={status} errorTitle="Could not load Telegram">
          {(data) =>
            data.linked ? (
              <Linked status={data} focusConnectRef={focusConnectRef} />
            ) : !data.available ? (
              <p className="text-muted-foreground">
                The Telegram bot is not set up on this server.
              </p>
            ) : (
              <NotLinked
                link={link}
                expired={expired}
                pending={create.isPending}
                error={create.error}
                onConnect={connect}
                focusConnectRef={focusConnectRef}
              />
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  )
}

function NotLinked({
  link,
  expired,
  pending,
  error,
  onConnect,
  focusConnectRef,
}: {
  link: ActiveLink | null
  expired: boolean
  pending: boolean
  error: Error | null
  onConnect(): void
  focusConnectRef: RefObject<boolean>
}) {
  const connectButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!focusConnectRef.current) return
    focusConnectRef.current = false
    connectButton.current?.focus()
  }, [focusConnectRef])

  if (link) {
    return (
      <div className="flex flex-col items-start gap-2">
        {/* A link, not a button: it opens Telegram (a new tab or the app). */}
        <a
          href={link.url}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants()}
        >
          <SendIcon data-icon="inline-start" aria-hidden="true" />
          Open Telegram
          <ExternalLinkIcon data-icon="inline-end" aria-hidden="true" />
        </a>
        <p className="text-muted-foreground">
          Press Start in the chat with the bot. The link works once, for{" "}
          <MinutesLeft deadline={link.deadline} />.
        </p>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {error && (
        <Alert variant="destructive">
          <AlertTitle>{describeError(error)}</AlertTitle>
        </Alert>
      )}
      {expired && (
        <p className="text-muted-foreground">
          The link expired. Connect again.
        </p>
      )}
      <Button
        ref={connectButton}
        onClick={onConnect}
        disabled={pending}
        focusableWhenDisabled
      >
        {pending && <Spinner data-icon="inline-start" aria-hidden="true" />}
        Connect Telegram
      </Button>
    </div>
  )
}

/**
 * The minutes left, counted down while the link is out. Not announced: the
 * card is a polite live region, which would read it out every minute.
 */
function MinutesLeft({ deadline }: { deadline: number }) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 10_000)
    return () => clearInterval(timer)
  }, [])
  return <span aria-live="off">{minutesLeft(deadline)}</span>
}

function Linked({
  status,
  focusConnectRef,
}: {
  status: TelegramStatus
  /** Set while a confirmed Disconnect runs; cleared if it fails. */
  focusConnectRef: RefObject<boolean>
}) {
  const [asking, setAsking] = useState(false)
  const unlink = useUnlinkTelegram()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p>
        {status.username ? `Connected as @${status.username}` : "Connected"}
      </p>
      <Button variant="outline" onClick={() => setAsking(true)}>
        Disconnect
      </Button>
      <AlertDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open && !unlink.isPending) setAsking(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect Telegram?</AlertDialogTitle>
            <AlertDialogDescription>
              The TaskFlow bot will no longer know you. You can connect again at
              any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {unlink.error && (
            <Alert variant="destructive">
              <AlertTitle>{describeError(unlink.error)}</AlertTitle>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep connected</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={unlink.isPending}
              onClick={() => {
                focusConnectRef.current = true
                unlink.mutate(undefined, {
                  onSuccess: () => setAsking(false),
                  onError: () => (focusConnectRef.current = false),
                })
              }}
            >
              {unlink.isPending && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
