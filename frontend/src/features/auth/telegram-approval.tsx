import { useMutation, useQuery } from "@tanstack/react-query"
import { SendIcon } from "lucide-react"
import { useEffect, useEffectEvent, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { FormErrorAlert } from "@/features/auth/form-parts"
import { formErrorFrom } from "@/features/auth/validation"
import { api, ApiError } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"

/** How often the page asks whether the owner has answered in Telegram. */
const POLL_MS = 2000

/** The login is over: refused in Telegram, expired or finished. Any other
 * failure can pass, and the page asks on. */
function isOver(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 400
}

/**
 * Confirming a login in Telegram (#391), next to the code: the button has
 * the bot ask the owner, and the page shows the number to tap there. The
 * number ties the answer to this page: a Yes could confirm a login someone
 * else started at the same moment. The first question after the right
 * number brings the access token.
 */
export function TelegramApproval({
  token,
  paused,
  onExpired,
  onDenied,
}: {
  token: string
  /** A code is being checked: it uses the login up before its answer comes,
   * and a question in between would hear "expired". */
  paused: boolean
  onExpired: () => void
  onDenied: () => void
}) {
  const [refused, setRefused] = useState(false)
  const region = useRef<HTMLDivElement>(null)

  const ask = useMutation({
    mutationFn: async () => {
      const { data } = await api.POST("/api/v1/auth/mfa/telegram", {
        body: { mfa_token: token },
      })
      return data!
    },
    onError(error) {
      if (isOver(error)) onExpired()
      // Another press would fare no better; without an answer it may.
      else if (error instanceof ApiError) {
        setRefused(true)
        // The button that had the focus goes; the code is what is left.
        document.getElementById("code")?.focus()
      }
    },
  })

  const answer = useQuery({
    queryKey: ["mfa-telegram", token],
    enabled: ask.isSuccess && !paused,
    queryFn: async ({ signal }) => {
      const { data } = await api.POST("/api/v1/auth/mfa/telegram/status", {
        body: { mfa_token: token },
        signal,
      })
      return data!
    },
    retry: false, // the next question is the retry
    refetchInterval: ({ state }) =>
      isOver(state.error) || (state.data && "access_token" in state.data)
        ? false
        : POLL_MS,
    // The user is in Telegram then, maybe in this very window.
    refetchIntervalInBackground: true,
    gcTime: 0,
  })

  const accessToken =
    answer.data && "access_token" in answer.data
      ? answer.data.access_token
      : null
  const over = !paused && isOver(answer.error) ? answer.error.code : null

  const finish = useEffectEvent(() => {
    // GuestOnly sees the token and sends the user on.
    if (accessToken) tokenStore.setToken(accessToken)
    else if (over === "mfa_login_denied") onDenied()
    else if (over) onExpired()
  })
  useEffect(() => finish(), [accessToken, over])

  // The button that had the focus is gone. Once: the user may type a code.
  useEffect(() => {
    if (ask.isSuccess) region.current?.focus()
  }, [ask.isSuccess])

  if (ask.isSuccess) {
    return (
      <div
        role="status"
        aria-label="Confirm in Telegram"
        tabIndex={-1}
        ref={region}
        className="flex flex-col items-center gap-2 rounded-lg border p-4 text-center outline-none"
      >
        <p className="text-sm">
          Tap this number in the message from the TaskFlow bot:
        </p>
        <p className="text-3xl font-semibold tabular-nums">{ask.data.number}</p>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" />
          Waiting for your answer…
        </p>
      </div>
    )
  }

  const message = !ask.error
    ? null
    : ask.error instanceof ApiError && ask.error.status === 503
      ? "Telegram did not take the message. Use a code instead."
      : formErrorFrom(ask.error)

  return (
    <>
      <FormErrorAlert message={message} />
      {!refused && (
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={ask.isPending}
          onClick={() => ask.mutate()}
        >
          {ask.isPending ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : (
            <SendIcon data-icon="inline-start" aria-hidden="true" />
          )}
          Confirm in Telegram
        </Button>
      )}
    </>
  )
}
