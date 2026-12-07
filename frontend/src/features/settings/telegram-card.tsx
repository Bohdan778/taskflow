import { ExternalLinkIcon, SendIcon } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"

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

/** Whole minutes from now until `iso`, at least 1. */
function minutesUntil(iso: string): number {
  return Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 60_000))
}

/**
 * Linking the user's Telegram (#30). Connect Telegram asks for a one-time
 * link to the bot; the user opens it, presses Start, and the bot links the
 * account. Meanwhile the card asks for the status every few seconds and
 * shows the account once it is linked. The link is dropped when it expires.
 */
export function TelegramCard() {
  const titleId = useId()
  const [link, setLink] = useState<TelegramLink | null>(null)
  const [expired, setExpired] = useState(false)
  const status = useTelegramStatus({ waiting: link !== null })
  const create = useCreateTelegramLink()

  // The bot linked the account: the link has done its work.
  if (link && status.data?.linked) setLink(null)

  useEffect(() => {
    if (!link) return
    const timer = setTimeout(
      () => {
        setLink(null)
        setExpired(true)
      },
      Math.max(0, Date.parse(link.expires_at) - Date.now())
    )
    return () => clearTimeout(timer)
  }, [link])

  const connect = () => {
    setExpired(false)
    create.mutate(undefined, { onSuccess: setLink })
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
      <CardContent className="flex flex-col gap-3">
        <QueryState query={status} errorTitle="Could not load Telegram">
          {(data) =>
            data.linked ? (
              <Linked status={data} />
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
}: {
  link: TelegramLink | null
  expired: boolean
  pending: boolean
  error: Error | null
  onConnect(): void
}) {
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
        <p className="text-muted-foreground" aria-live="polite">
          Press Start in the chat with the bot. The link works once, for{" "}
          {minutesUntil(link.expires_at)} minutes.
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
      <Button onClick={onConnect} disabled={pending} focusableWhenDisabled>
        {pending && <Spinner data-icon="inline-start" aria-hidden="true" />}
        Connect Telegram
      </Button>
    </div>
  )
}

function Linked({ status }: { status: TelegramStatus }) {
  const [asking, setAsking] = useState(false)
  const unlink = useUnlinkTelegram()
  const statusRef = useRef<HTMLParagraphElement>(null)
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p ref={statusRef} tabIndex={-1} className="outline-none">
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
              onClick={() =>
                unlink.mutate(undefined, { onSuccess: () => setAsking(false) })
              }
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
