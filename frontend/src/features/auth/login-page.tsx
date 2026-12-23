import { useMutation } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"
import { Link, useLocation } from "react-router"

import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { AuthCard } from "@/features/auth/auth-card"
import {
  FormErrorAlert,
  FormNotice,
  SubmitButton,
} from "@/features/auth/form-parts"
import { GoogleSignIn } from "@/features/auth/google-button"
import { useGoogleSignInEnabled } from "@/features/auth/google-sign-in"
import { safeFrom } from "@/features/auth/guest-only"
import { useMailEnabled } from "@/features/auth/mail"
import { MfaStep } from "@/features/auth/mfa-step"
import { PasskeySignIn } from "@/features/auth/passkey-sign-in"
import { PasswordInput } from "@/features/auth/password-input"
import { useAuthForm } from "@/features/auth/use-auth-form"
import {
  fieldErrorsFrom,
  formErrorFrom,
  validateEmail,
  validateLoginPassword,
} from "@/features/auth/validation"
import { api, ApiError, type components } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"

/**
 * Router state other screens leave for the login page: the page to return to,
 * an email to fill in, and whether the register form just created the account.
 */
export type LoginState = {
  from?: string
  email?: string
  registered?: true
  /** A reset link just set a new password (#208). */
  passwordReset?: true
}

function loginStateFrom(state: unknown) {
  const { email, registered, expired, passwordReset } =
    typeof state === "object" && state !== null
      ? (state as Partial<Record<string, unknown>>)
      : {}
  return {
    email: typeof email === "string" ? email : undefined,
    registered: registered === true,
    passwordReset: passwordReset === true,
    // Set by RequireAuth on the redirect after the server rejected the token.
    expired: expired === true,
  }
}

export function LoginPage() {
  const location = useLocation()
  const from = safeFrom(location.state)
  const {
    email: prefill,
    registered,
    expired,
    passwordReset,
  } = loginStateFrom(location.state)
  const mailEnabled = useMailEnabled()
  const googleEnabled = useGoogleSignInEnabled()
  const form = useAuthForm(
    { email: validateEmail, password: validateLoginPassword },
    { email: prefill }
  )
  const [formError, setFormError] = useState<string | null>(null)
  // A login waiting for its second step (#210): its token, and whether
  // Telegram can confirm it (#391).
  const [pending, setPending] = useState<{
    token: string
    telegram: boolean
  } | null>(null)
  const [mfaEnded, setMfaEnded] = useState<"expired" | "denied" | null>(null)

  const login = useMutation({
    mutationFn: async (body: components["schemas"]["UserLogin"]) => {
      const { data } = await api.POST("/api/v1/auth/login", { body })
      return data!
    },
    onSuccess(data) {
      if ("mfa_token" in data) {
        setPending({ token: data.mfa_token, telegram: data.telegram })
        return
      }
      // GuestOnly sees the token and sends the user on.
      tokenStore.setToken(data.access_token)
    },
    onError(error) {
      if (error instanceof ApiError && error.status === 401) {
        setFormError("Incorrect email or password.")
        return
      }
      const fieldErrors = fieldErrorsFrom(error)
      if (Object.keys(fieldErrors).length > 0) {
        form.showErrors(fieldErrors)
        return
      }
      setFormError(formErrorFrom(error))
    },
  })

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    setMfaEnded(null)
    if (!form.validateAll()) return
    login.mutate({
      email: form.values.email.trim(),
      password: form.values.password,
    })
  }

  const notice =
    mfaEnded === "expired"
      ? "This login has expired. Log in again."
      : mfaEnded === "denied"
        ? "This login was cancelled in Telegram."
        : registered
          ? "Your account was created. Log in to continue."
          : passwordReset
            ? "Your password was changed, and every device was logged out. Log in with the new password."
            : expired
              ? "Your session has expired. Log in again."
              : null

  if (pending) {
    const back = (ended: "expired" | "denied" | null) => {
      setPending(null)
      setMfaEnded(ended)
      login.reset()
    }
    return (
      <AuthCard
        title="Two-step login"
        description={
          pending.telegram
            ? "Your password is right. Confirm it is you with a code or in Telegram."
            : "Your password is right. Confirm it is you with a code."
        }
      >
        <MfaStep
          token={pending.token}
          telegram={pending.telegram}
          onExpired={() => back("expired")}
          onDenied={() => back("denied")}
          onCancel={() => back(null)}
        />
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Login"
      description="Log in to your TaskFlow account."
      footer={
        <p className="text-sm text-muted-foreground">
          No account yet?{" "}
          <Link
            to="/register"
            state={from ? { from } : undefined}
            className="text-foreground underline underline-offset-4"
          >
            Create one
          </Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate>
        <FieldGroup>
          <FormNotice message={notice} />
          <FormErrorAlert message={formError} />
          <Field data-invalid={!!form.errors.email || undefined}>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input
              type="email"
              // "webauthn": the browser offers passkeys among the suggestions (#211).
              autoComplete="username webauthn"
              {...form.field("email")}
            />
            <FieldError id="email-error">{form.errors.email}</FieldError>
          </Field>
          <Field data-invalid={!!form.errors.password || undefined}>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <PasswordInput
              autoComplete="current-password"
              {...form.field("password")}
            />
            <FieldError id="password-error">{form.errors.password}</FieldError>
            {/* After the field, so Tab goes from email to password (#208). */}
            {mailEnabled && (
              <Link
                to="/forgot-password"
                state={
                  form.values.email.trim()
                    ? ({ email: form.values.email.trim() } satisfies LoginState)
                    : undefined
                }
                className="self-end text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                Forgot password?
              </Link>
            )}
          </Field>
          <SubmitButton
            pending={login.isPending}
            label="Log in"
            pendingLabel="Logging in…"
          />
          <GoogleSignIn from={from} />
          <PasskeySignIn separator={!googleEnabled} />
        </FieldGroup>
      </form>
    </AuthCard>
  )
}
