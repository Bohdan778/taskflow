import { useMutation } from "@tanstack/react-query"
import { useEffect, useState, type FormEvent } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { AuthCard } from "@/features/auth/auth-card"
import { FormErrorAlert, SubmitButton } from "@/features/auth/form-parts"
import type { LoginState } from "@/features/auth/login-page"
import { tokenFromHash } from "@/features/auth/mail"
import { NewPasswordHelp } from "@/features/auth/new-password-help"
import { PasswordInput } from "@/features/auth/password-input"
import { useAuthForm } from "@/features/auth/use-auth-form"
import {
  formErrorFrom,
  validateNewPassword,
  validateRepeat,
} from "@/features/auth/validation"
import { api, ApiError } from "@/lib/api"
import { bodyFieldError } from "@/lib/api/errors"
import { tokenStore } from "@/lib/auth/token-store"

const LINK_INVALID =
  "This link is invalid or has expired: each link works once, and a newer email replaces it."

/**
 * Sets a new password from the link of a reset email (#208), whether or not
 * someone is logged in here: the link may open in any browser. The new
 * password ends every session, this browser's too, so the page then sends
 * the user to log in with it.
 */
export function ResetPasswordPage() {
  const location = useLocation()
  const navigate = useNavigate()
  // Read once, then dropped from the address: the link works for a while,
  // and the history entry must not keep it.
  // The token of the link. A newer link opened in the same tab changes only
  // the hash, which does not load the page again: its token replaces the
  // one the form had. The address then loses it.
  const [token, setToken] = useState(() => tokenFromHash(location.hash))
  const [hashSeen, setHashSeen] = useState(location.hash)
  const { pathname, search, hash } = location
  useEffect(() => {
    if (hash) void navigate({ pathname, search }, { replace: true })
  }, [hash, pathname, search, navigate])
  const form = useAuthForm(
    {
      new_password: (value) => validateNewPassword(value),
      confirm_password: validateRepeat(
        "new_password",
        "Repeat the new password."
      ),
    },
    {},
    { rechecks: { new_password: ["confirm_password"] } }
  )
  const [formError, setFormError] = useState<string | null>(
    token === null ? LINK_INVALID : null
  )
  if (hash && hash !== hashSeen) {
    // Set while rendering, not in an effect: React renders again at once.
    setHashSeen(hash)
    const fresh = tokenFromHash(hash)
    if (fresh !== null && fresh !== token) {
      setToken(fresh)
      setFormError(null)
    }
  }

  const reset = useMutation({
    mutationFn: async (new_password: string) => {
      await api.POST("/api/v1/auth/reset-password", {
        body: { token: token!, new_password },
      })
    },
    onSuccess() {
      // The server ended every session; this browser's token is dead too.
      if (tokenStore.getToken() !== null) tokenStore.clearToken("logout")
      const state: LoginState = { passwordReset: true }
      void navigate("/login", { replace: true, state })
    },
    onError(error) {
      if (error instanceof ApiError && error.code === "invalid_token") {
        setFormError(LINK_INVALID)
        return
      }
      const newError = bodyFieldError(error, "new_password")
      if (newError) {
        form.showErrors({ new_password: newError })
        return
      }
      setFormError(formErrorFrom(error))
    },
  })

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(token === null ? LINK_INVALID : null)
    if (token === null || !form.validateAll()) return
    reset.mutate(form.values.new_password)
  }

  return (
    <AuthCard
      title="Set a new password"
      description="Choose the password you will log in with. Every device that is logged in will be logged out."
      footer={
        <p className="text-sm text-muted-foreground">
          Need a new link?{" "}
          <Link
            to="/forgot-password"
            className="text-foreground underline underline-offset-4"
          >
            Forgot password
          </Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate>
        <FieldGroup>
          <FormErrorAlert message={formError} />
          <Field data-invalid={!!form.errors.new_password || undefined}>
            <FieldLabel htmlFor="new_password">New password</FieldLabel>
            <PasswordInput
              autoComplete="new-password"
              {...form.field("new_password", { hintId: "password-rules" })}
            />
            {form.errors.new_password && (
              <FieldError id="new_password-error">
                {form.errors.new_password}
              </FieldError>
            )}
            <NewPasswordHelp
              password={form.values.new_password}
              rulesId="password-rules"
            />
          </Field>
          <Field data-invalid={!!form.errors.confirm_password || undefined}>
            <FieldLabel htmlFor="confirm_password">
              Repeat new password
            </FieldLabel>
            <PasswordInput
              autoComplete="new-password"
              {...form.field("confirm_password")}
            />
            {form.errors.confirm_password && (
              <FieldError id="confirm_password-error">
                {form.errors.confirm_password}
              </FieldError>
            )}
          </Field>
          <SubmitButton
            pending={reset.isPending}
            label="Set password"
            pendingLabel="Setting password…"
          />
        </FieldGroup>
      </form>
    </AuthCard>
  )
}
