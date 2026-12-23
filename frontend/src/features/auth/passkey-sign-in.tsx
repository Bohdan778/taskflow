import { useMutation } from "@tanstack/react-query"
import { KeyRoundIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { FieldSeparator } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { FormErrorAlert } from "@/features/auth/form-parts"
import {
  autofillSupported,
  isCancelled,
  passkeysSupported,
  signInWithPasskey,
} from "@/features/auth/passkeys"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"
import { tokenStore } from "@/lib/auth/token-store"

// The server keeps a ceremony 5 minutes: the email field's request is made
// again before that, so a passkey picked late still signs in.
const AUTOFILL_RENEW_MS = 4 * 60 * 1000
const AFTER_A_PICK = new Set([
  "invalid_passkey_ceremony",
  "unknown_passkey",
  "passkey_refused",
])

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "unknown_passkey") {
      return "This passkey does not sign in to any TaskFlow account. It may have been removed in Settings."
    }
    if (error.code === "invalid_passkey_ceremony") {
      return "The passkey request expired. Try again."
    }
    if (error.code === "passkey_refused") {
      return "The passkey could not be verified. Try again."
    }
  }
  if (error instanceof DOMException) {
    if (error.name === "SecurityError") {
      return "Passkeys do not work on this address. Open TaskFlow on its own domain."
    }
    return "Your browser could not use the passkey. Try again."
  }
  return describeError(error)
}

/**
 * Signing in with a passkey (#211) on the login page: a button that opens the
 * browser's passkey dialog, and, where the browser can, its passkeys among
 * the email field's suggestions (the field has autocomplete "username
 * webauthn"). Either way the server's token logs in; GuestOnly sends the user
 * on. Shows nothing in a browser without passkeys.
 */
export function PasskeySignIn({ separator }: { separator: boolean }) {
  const [supported] = useState(passkeysSupported)
  const [error, setError] = useState<string | null>(null)
  const autofill = useRef<AbortController | null>(null)
  // Settles once the email field's request is over: the browser takes one
  // request at a time and refuses a second while the first is still being
  // torn down ("a request is already pending").
  const autofillDone = useRef<Promise<void>>(Promise.resolve())
  const renew = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const buttonRequest = useRef<AbortController | null>(null)
  const [round, setRound] = useState(0)

  // The email field's suggestions: one request waits until the user picks a
  // passkey there, the button aborts it, and it is made again afterwards.
  // It is the browser's offer, not the user's ask: until a passkey is picked
  // its failures (offline, a limit) show nothing.
  useEffect(() => {
    if (!supported) return
    const controller = new AbortController()
    autofill.current = controller
    let picked = false
    autofillDone.current = (async () => {
      if (!(await autofillSupported()) || controller.signal.aborted) return
      renew.current = setTimeout(() => {
        controller.abort()
        setRound((n) => n + 1)
      }, AUTOFILL_RENEW_MS)
      try {
        const token = await signInWithPasskey(
          "conditional",
          controller.signal,
          () => {
            // A sign-in under way is not cut off by the renewal.
            picked = true
            clearTimeout(renew.current)
          }
        )
        if (token) tokenStore.setToken(token)
      } catch (caught) {
        if (controller.signal.aborted || !picked) return
        setError(messageFor(caught))
        // After a passkey the server refused, the field offers passkeys again.
        if (caught instanceof ApiError && AFTER_A_PICK.has(caught.code)) {
          setRound((n) => n + 1)
        }
      }
    })()
    return () => {
      clearTimeout(renew.current)
      controller.abort()
    }
  }, [supported, round])

  // Leaving the page closes the browser's dialog of the button too.
  useEffect(() => () => buttonRequest.current?.abort(), [])

  const button = useMutation({
    mutationFn: async () => {
      clearTimeout(renew.current)
      autofill.current?.abort()
      await autofillDone.current
      const controller = new AbortController()
      buttonRequest.current = controller
      return signInWithPasskey("optional", controller.signal)
    },
    onMutate: () => setError(null),
    onSuccess: (token) => {
      if (token) tokenStore.setToken(token)
    },
    onError: (caught) => {
      if (isCancelled(caught)) return
      setError(messageFor(caught))
    },
    onSettled: () => setRound((n) => n + 1),
  })

  if (!supported) return null
  return (
    <>
      {separator && (
        <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">
          or
        </FieldSeparator>
      )}
      <FormErrorAlert message={error} />
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={button.isPending}
        onClick={() => button.mutate()}
      >
        {button.isPending ? (
          <Spinner aria-hidden="true" />
        ) : (
          <KeyRoundIcon aria-hidden="true" />
        )}
        Sign in with a passkey
      </Button>
    </>
  )
}
