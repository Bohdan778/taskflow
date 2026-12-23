import { useMutation } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { AuthCard } from "@/features/auth/auth-card"
import { FormErrorAlert, SubmitButton } from "@/features/auth/form-parts"
import { GoogleSignIn } from "@/features/auth/google-button"
import { safeFrom } from "@/features/auth/guest-only"
import type { LoginState } from "@/features/auth/login-page"
import { NewPasswordHelp } from "@/features/auth/new-password-help"
import { PasswordInput } from "@/features/auth/password-input"
import { useAuthForm } from "@/features/auth/use-auth-form"
import {
  fieldErrorsFrom,
  formErrorFrom,
  validateEmail,
  validateNewPassword,
  validateRepeat,
} from "@/features/auth/validation"
import { api, ApiError, type components } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"

type Credentials = components["schemas"]["UserCreate"]

const EMAIL_TAKEN = "An account with this email already exists."

/**
 * Creates the account, then logs in with the same credentials. Returns the
 * token, or null when the account exists but the login failed: the form can
 * no longer be retried (the email is taken now), so the user logs in instead.
 */
async function registerAndLogin(body: Credentials): Promise<string | null> {
  await api.POST("/api/v1/auth/register", { body })
  try {
    const { data } = await api.POST("/api/v1/auth/login", { body })
    // A new account has no second step (#210); were it asked for anyway,
    // the user finishes on the login page.
    return "access_token" in data! ? data.access_token : null
  } catch {
    return null
  }
}

export function RegisterPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const from = safeFrom(location.state)
  const form = useAuthForm(
    {
      email: validateEmail,
      password: (value, values) => validateNewPassword(value, values.email),
      confirm_password: validateRepeat("password", "Repeat the password."),
    },
    {},
    {
      rechecks: {
        email: ["password"],
        password: ["confirm_password"],
      },
    }
  )
  const [formError, setFormError] = useState<string | null>(null)

  const register = useMutation({
    mutationFn: registerAndLogin,
    onSuccess(token, { email }) {
      if (token !== null) {
        // GuestOnly sees the token and sends the user on.
        tokenStore.setToken(token)
        return
      }
      const state: LoginState = {
        email,
        registered: true,
        ...(from && { from }),
      }
      void navigate("/login", { replace: true, state })
    },
    onError(error) {
      if (error instanceof ApiError && error.status === 409) {
        form.showErrors({ email: EMAIL_TAKEN })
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
    if (!form.validateAll()) return
    register.mutate({
      email: form.values.email.trim(),
      password: form.values.password,
    })
  }

  return (
    <AuthCard
      title="Register"
      description="Create a TaskFlow account."
      footer={
        <p className="text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link
            to="/login"
            state={from ? { from } : undefined}
            className="text-foreground underline underline-offset-4"
          >
            Log in
          </Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate>
        <FieldGroup>
          <FormErrorAlert message={formError} />
          <Field data-invalid={!!form.errors.email || undefined}>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input type="email" autoComplete="email" {...form.field("email")} />
            {form.errors.email && (
              <FieldError id="email-error">
                {form.errors.email}
                {form.errors.email === EMAIL_TAKEN && (
                  <>
                    {" "}
                    <Link
                      to="/login"
                      state={
                        {
                          email: form.values.email.trim(),
                          ...(from && { from }),
                        } satisfies LoginState
                      }
                      className="whitespace-nowrap text-foreground underline underline-offset-4"
                    >
                      Log in instead
                    </Link>
                  </>
                )}
              </FieldError>
            )}
          </Field>
          <Field data-invalid={!!form.errors.password || undefined}>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <PasswordInput
              autoComplete="new-password"
              {...form.field("password", { hintId: "password-rules" })}
            />
            {form.errors.password && (
              <FieldError id="password-error">
                {form.errors.password}
              </FieldError>
            )}
            <NewPasswordHelp
              password={form.values.password}
              email={form.values.email}
              rulesId="password-rules"
            />
          </Field>
          <Field data-invalid={!!form.errors.confirm_password || undefined}>
            <FieldLabel htmlFor="confirm_password">Repeat password</FieldLabel>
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
            pending={register.isPending}
            label="Create account"
            pendingLabel="Creating account…"
          />
          <GoogleSignIn from={from} />
        </FieldGroup>
      </form>
    </AuthCard>
  )
}
