import { ExternalLinkIcon, SendIcon } from "lucide-react"
import { type RefObject, useEffect, useId, useRef, useState } from "react"

import { QueryState } from "@/components/query-state"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { formErrorFrom } from "@/features/auth/validation"
import { ConfirmPasswordForm } from "@/features/settings/confirm-password-form"
import {
  DisconnectButton,
  useFocusAfterDisconnect,
} from "@/features/settings/disconnect-button"
import { useSignInMethods } from "@/features/settings/sign-in-methods-api"
import {
  type ActiveLink,
  type TelegramStatus,
  useCreateTelegramLink,
  useTelegramStatus,
  useUnlinkTelegram,
} from "@/features/settings/telegram-api"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"

/** "N minutes" left until `deadline`, at least 1. */
function minutesLeft(deadline: number): string {
  const minutes = Math.max(
    1,
    Math.ceil((deadline - performance.now()) / 60_000)
  )
  return minutes === 1 ? "1 minute" : `${minutes} minutes`
}

/**
 * Linking the user's Telegram (#30). Connect Telegram asks for the password
 * (#401), then for a one-time link to the bot; the user opens it, presses
 * Start, and the bot links the account. Meanwhile the card asks for the
 * status every few seconds and shows the account once it is linked. The link
 * is dropped when it expires.
 */
export function TelegramCard() {
  const titleId = useId()
  const [asking, setAsking] = useState(false)
  const [link, setLink] = useState<ActiveLink | null>(null)
  const [expired, setExpired] = useState(false)
  const status = useTelegramStatus({ waiting: link !== null })
  const noPassword = useSignInMethods().data?.password === false
  // Set when Disconnect is confirmed, or the password step is left: the
  // Connect button that comes instead takes focus, which would otherwise
  // fall to <body>.
  const focusConnectRef = useRef(false)

  // The bot linked the account: the link has done its work.
  if (link && status.data?.linked) setLink(null)
  // Linked from another tab meanwhile.
  if (asking && status.data?.linked) setAsking(false)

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
    setAsking(true)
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
            !data.linked && !data.available ? (
              <p className="text-muted-foreground">
                The Telegram bot is not set up on this server.
              </p>
            ) : (
              <>
                {/* What connecting allows, said before it is done (#383). */}
                {data.available && (
                  <p className="text-muted-foreground">
                    The Telegram you connect can also sign in to your TaskFlow
                    account, without your password, through the Mini App:
                    TaskFlow opened inside Telegram. Connect only your own
                    Telegram.
                  </p>
                )}
                {data.linked ? (
                  <Linked status={data} focusConnectRef={focusConnectRef} />
                ) : asking ? (
                  <PasswordStep
                    onLink={(made) => {
                      setAsking(false)
                      setLink(made)
                    }}
                    onCancel={() => {
                      focusConnectRef.current = true
                      setAsking(false)
                    }}
                  />
                ) : link ? (
                  <OpenLink link={link} />
                ) : noPassword ? (
                  <NoPassword focusConnectRef={focusConnectRef} />
                ) : (
                  <NotLinked
                    expired={expired}
                    onConnect={connect}
                    focusConnectRef={focusConnectRef}
                  />
                )}
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  )
}

function linkErrorText(error: Error): string {
  // A 429 says how long to wait; the rest, what the server said.
  return error instanceof ApiError && error.status === 429
    ? formErrorFrom(error)
    : describeError(error)
}

function PasswordStep({
  onLink,
  onCancel,
}: {
  onLink: (link: ActiveLink) => void
  onCancel: () => void
}) {
  return (
    <ConfirmPasswordForm
      id="telegram_password"
      confirm={useCreateTelegramLink()}
      submitLabel="Get link"
      errorText={linkErrorText}
      onConfirmed={onLink}
      onCancel={onCancel}
    />
  )
}

function OpenLink({ link }: { link: ActiveLink }) {
  // It comes in place of the password form, which had the focus.
  const open = useRef<HTMLAnchorElement>(null)
  useEffect(() => open.current?.focus(), [])
  return (
    <div className="flex flex-col items-start gap-2">
      {/* A link, not a button: it opens Telegram (a new tab or the app). */}
      <a
        ref={open}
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

function NoPassword({
  focusConnectRef,
}: {
  focusConnectRef: RefObject<boolean>
}) {
  const note = useFocusAfterDisconnect<HTMLParagraphElement>(focusConnectRef)
  return (
    <p ref={note} tabIndex={-1} className="text-muted-foreground outline-none">
      Your account has no password yet. The Telegram you connect can sign in
      without it, so set one under Sign-in methods first.
    </p>
  )
}

function NotLinked({
  expired,
  onConnect,
  focusConnectRef,
}: {
  expired: boolean
  onConnect(): void
  focusConnectRef: RefObject<boolean>
}) {
  const connectButton = useFocusAfterDisconnect(focusConnectRef)

  return (
    <div className="flex flex-col items-start gap-2">
      {expired && (
        <p className="text-muted-foreground">
          The link expired. Connect again.
        </p>
      )}
      <Button ref={connectButton} onClick={onConnect}>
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
  focusConnectRef: RefObject<boolean>
}) {
  const unlink = useUnlinkTelegram()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p>
        {status.username ? `Connected as @${status.username}` : "Connected"}
      </p>
      <DisconnectButton
        service="Telegram"
        description="The TaskFlow bot will no longer know you. This Telegram will no longer sign in to your account. You can connect again at any time."
        disconnect={unlink}
        focusConnectRef={focusConnectRef}
      />
    </div>
  )
}
