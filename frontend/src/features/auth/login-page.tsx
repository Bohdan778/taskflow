import { useMutation } from "@tanstack/react-query"
import { CircleAlertIcon } from "lucide-react"
import { useState, type FormEvent } from "react"
import { Link, useLocation } from "react-router"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { AuthCard } from "@/features/auth/auth-card"
import { safeFrom } from "@/features/auth/guest-only"
import { PasswordInput } from "@/features/auth/password-input"
import { useSession } from "@/features/auth/session"
import { useAuthForm } from "@/features/auth/use-auth-form"
import {
  fieldErrorsFrom,
  formErrorFrom,
  validateEmail,
  validateLoginPassword,
} from "@/features/auth/validation"
import { api, ApiError, type components } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"

/** Router state the register page leaves when it sends the user here. */
export type RegisteredState = { email: string; registered: true }

function registeredFrom(state: unknown): RegisteredState | null {
  if (typeof state !== "object" || state === null) return null
  const { email, registered } = state as Partial<Record<string, unknown>>
  return registered === true && typeof email === "string"
    ? { email, registered }
    : null
}

export function LoginPage() {
  const location = useLocation()
  const { endedBy } = useSession()
  const from = safeFrom(location.state)
  const registered = registeredFrom(location.state)
  const form = useAuthForm(
    { email: validateEmail, password: validateLoginPassword },
    { email: registered?.email }
  )
  const [formError, setFormError] = useState<string | null>(null)

  const login = useMutation({
    mutationFn: async (body: components["schemas"]["UserLogin"]) => {
      const { data } = await api.POST("/api/v1/auth/login", { body })
      return data!
    },
    // GuestOnly sees the token and sends the user on.
    onSuccess: (data) => tokenStore.setToken(data.access_token),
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
    if (!form.validateAll()) return
    login.mutate({
      email: form.values.email.trim(),
      password: form.values.password,
    })
  }

  const notice = registered
    ? "Your account was created. Log in to continue."
    : endedBy === "expired"
      ? "Your session has expired. Log in again."
      : null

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
          {notice && (
            <Alert role="status">
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          )}
          {formError && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
          <Field data-invalid={!!form.errors.email || undefined}>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input type="email" autoComplete="email" {...form.field("email")} />
            <FieldError id="email-error">{form.errors.email}</FieldError>
          </Field>
          <Field data-invalid={!!form.errors.password || undefined}>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <PasswordInput
              autoComplete="current-password"
              {...form.field("password")}
            />
            <FieldError id="password-error">{form.errors.password}</FieldError>
          </Field>
          <Button type="submit" size="lg" disabled={login.isPending}>
            {login.isPending ? (
              <>
                <Spinner data-icon="inline-start" aria-hidden="true" />
                Logging in…
              </>
            ) : (
              "Log in"
            )}
          </Button>
        </FieldGroup>
      </form>
    </AuthCard>
  )
}
