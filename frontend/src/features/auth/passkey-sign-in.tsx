import { useMutation } from "@tanstack/react-query"
import { KeyRoundIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { FieldSeparator } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { FormErrorAlert } from "@/features/auth/form-parts"
import {
  autofillSupported,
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
  const [round, setRound] = useState(0)

  // The email field's suggestions: one request waits until the user picks a
  // passkey there, the button aborts it, and it is made again afterwards.
  useEffect(() => {
    if (!supported) return
    const controller = new AbortController()
    autofill.current = controller
    let renew: ReturnType<typeof setTimeout> | undefined
    void (async () => {
      if (!(await autofillSupported()) || controller.signal.aborted) return
      renew = setTimeout(() => {
        controller.abort()
        setRound((n) => n + 1)
      }, AUTOFILL_RENEW_MS)
      try {
        const token = await signInWithPasskey(
          "conditional",
          controller.signal
        )
        if (token) tokenStore.setToken(token)
      } catch (caught) {
        if (controller.signal.aborted) return
        setError(messageFor(caught))
        // After a passkey the server refused, the field offers passkeys again.
        // Not after a failure with no passkey picked (offline, a limit), which
        // would only repeat at once.
        if (caught instanceof ApiError && AFTER_A_PICK.has(caught.code)) {
          setRound((n) => n + 1)
        }
      }
    })()
    return () => {
      clearTimeout(renew)
      controller.abort()
    }
  }, [supported, round])

  const button = useMutation({
    mutationFn: async () => {
      autofill.current?.abort()
      return signInWithPasskey("optional", new AbortController().signal)
    },
    onMutate: () => setError(null),
    onSuccess: (token) => {
      if (token) tokenStore.setToken(token)
    },
    onError: (caught) => setError(messageFor(caught)),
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
