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
import type { LoginState } from "@/features/auth/login-page"
import { useAuthForm } from "@/features/auth/use-auth-form"
import {
  fieldErrorsFrom,
  formErrorFrom,
  validateEmail,
} from "@/features/auth/validation"
import { api, ApiError } from "@/lib/api"

/**
 * Asks for a link to set a new password (#208). The server answers the same
 * for any email, registered or not, so the page says the same too: where
 * the email goes if there is such an account with a confirmed address.
 */
export function ForgotPasswordPage() {
  const location = useLocation()
  const prefill = (location.state as LoginState | null)?.email
  const form = useAuthForm(
    { email: validateEmail },
    { email: typeof prefill === "string" ? prefill : "" }
  )
  const [formError, setFormError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)

  const request = useMutation({
    mutationFn: async (email: string) => {
      await api.POST("/api/v1/auth/forgot-password", { body: { email } })
    },
    onSuccess: (_, email) => setSentTo(email),
    onError(error) {
      if (error instanceof ApiError && error.code === "mail_unavailable") {
        setFormError(
          "This server does not send emails, so the password cannot be reset here."
        )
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
    request.mutate(form.values.email.trim())
  }

  const footer = (
    <p className="text-sm text-muted-foreground">
      Remembered it?{" "}
      <Link
        to="/login"
        state={
          form.values.email.trim()
            ? ({ email: form.values.email.trim() } satisfies LoginState)
            : undefined
        }
        className="text-foreground underline underline-offset-4"
      >
        Log in
      </Link>
    </p>
  )

  if (sentTo !== null) {
    return (
      <AuthCard
        title="Check your email"
        description="The link to set a new password is on its way."
        footer={footer}
      >
        <FieldGroup>
          <FormNotice
            message={`If ${sentTo} belongs to a TaskFlow account with a confirmed address, we have sent it a link to set a new password. The link works once, for a short time.`}
          />
          <p className="text-sm text-muted-foreground">
            No email after a few minutes? Look in the spam folder. An address
            that was never confirmed gets no link: log in and confirm it first.
          </p>
        </FieldGroup>
      </AuthCard>
    )
  }

  return (
    <AuthCard
      title="Forgot password"
      description="Get a link to set a new password."
      footer={footer}
    >
      <form onSubmit={onSubmit} noValidate>
        <FieldGroup>
          <FormErrorAlert message={formError} />
          <Field data-invalid={!!form.errors.email || undefined}>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input
              type="email"
              autoComplete="username"
              {...form.field("email")}
            />
            <FieldError id="email-error">{form.errors.email}</FieldError>
          </Field>
          <SubmitButton
            pending={request.isPending}
            label="Send link"
            pendingLabel="Sending…"
          />
        </FieldGroup>
      </form>
    </AuthCard>
  )
}
