import { useMutation } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { AuthCard } from "@/features/auth/auth-card"
import { FormErrorAlert, FormNotice } from "@/features/auth/form-parts"
import { MfaStep } from "@/features/auth/mfa-step"
import { useSession } from "@/features/auth/session"
import { formErrorFrom } from "@/features/auth/validation"
import { api, ApiError } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"
import {
  openInBrowser,
  rememberMiniAppUser,
  type MiniApp,
} from "@/lib/telegram/mini-app"

/**
 * The launches that already signed in again after an expired session. Once
 * per page load is enough: a second expiry means that something is wrong, and
 * signing in over and over would not mend it.
 */
const signedInAgain = new WeakSet<MiniApp>()

/**
 * Stands in for the login and register forms inside Telegram (#204): signs in
 * with the data of the launch, which Telegram signed. No password, Google or
 * passkey here: a Telegram account that is not connected yet is told how to
 * connect it.
 */
export function MiniAppLogin({ app }: { app: MiniApp }) {
  const { endedBy } = useSession()
  // Not after Log out: the user has just chosen to leave.
  const [automatic] = useState(
    () => endedBy === null || (endedBy === "expired" && !signedInAgain.has(app))
  )
  // How the two-step login ended without a session; null before that.
  const [mfaEnded, setMfaEnded] = useState<"expired" | "cancelled" | null>(null)

  const signIn = useMutation({
    mutationFn: async () => {
      const { data } = await api.POST("/api/v1/auth/telegram", {
        body: { init_data: app.initData },
      })
      return data!
    },
    onSuccess(data) {
      // From here on a session can only be this Telegram account's, whether
      // it starts now or after the code.
      rememberMiniAppUser()
      // GuestOnly sees the token and sends the user on.
      if ("access_token" in data) tokenStore.setToken(data.access_token)
    },
  })
  const { mutate } = signIn

  // Once: StrictMode runs the effect twice.
  const sent = useRef(false)
  useEffect(() => {
    if (!automatic || sent.current) return
    sent.current = true
    if (endedBy === "expired") signedInAgain.add(app)
    mutate()
  }, [automatic, endedBy, app, mutate])

  if (signIn.data && "mfa_token" in signIn.data) {
    const back = (ended: "expired" | "cancelled") => {
      setMfaEnded(ended)
      signIn.reset()
    }
    return (
      <AuthCard
        title="Two-step login"
        description="Telegram has confirmed your account. Confirm it is you with a code."
      >
        <div className="touch-targets">
          {/* Not a tap in Telegram: it is already the first step here. */}
          <MfaStep
            token={signIn.data.mfa_token}
            telegram={false}
            onExpired={() => back("expired")}
            onDenied={() => back("cancelled")}
            onCancel={() => back("cancelled")}
          />
        </div>
      </AuthCard>
    )
  }

  const { error } = signIn
  const code = error instanceof ApiError ? error.code : null

  if (code === "telegram_not_linked") {
    return (
      <AuthCard
        title="Connect Telegram to TaskFlow"
        description="Open TaskFlow in your browser, go to Settings → Telegram and choose Connect Telegram. Then come back here."
      >
        <div className="flex touch-targets flex-col gap-3">
          <Button
            size="lg"
            onClick={() => openInBrowser(`${window.location.origin}/settings`)}
          >
            Open Settings in the browser
          </Button>
          <Button size="lg" variant="outline" onClick={() => mutate()}>
            Try again
          </Button>
        </div>
      </AuthCard>
    )
  }

  let body
  if (code === "invalid_init_data") {
    // No button: the same data would be refused again.
    body = (
      <FormErrorAlert message="This sign-in has expired. Close TaskFlow and open it again from the bot." />
    )
  } else if (error) {
    body = (
      <>
        <FormErrorAlert message={formErrorFrom(error)} />
        <Button size="lg" onClick={() => mutate()}>
          Try again
        </Button>
      </>
    )
  } else if (signIn.isIdle && (!automatic || mfaEnded !== null)) {
    body = (
      <>
        <FormNotice
          message={
            mfaEnded === "expired"
              ? "This login has expired. Log in again."
              : mfaEnded === null && endedBy === "expired"
                ? "Your session has expired. Log in again."
                : "You are logged out."
          }
        />
        <Button size="lg" onClick={() => mutate()}>
          Log in
        </Button>
      </>
    )
  } else {
    body = (
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner aria-hidden="true" role={undefined} aria-label={undefined} />
        Signing in with Telegram…
      </p>
    )
  }

  return (
    <AuthCard title="Login" description="With your Telegram account.">
      <div className="flex touch-targets flex-col gap-4">{body}</div>
    </AuthCard>
  )
}
