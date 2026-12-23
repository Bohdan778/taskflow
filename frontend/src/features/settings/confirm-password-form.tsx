import type { UseMutationResult } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { FormErrorAlert } from "@/features/auth/form-parts"
import { PasswordInput } from "@/features/auth/password-input"
import { useAuthForm } from "@/features/auth/use-auth-form"
import { formErrorFrom, WRONG_PASSWORD } from "@/features/auth/validation"
import { ApiError } from "@/lib/api"

/** Submit and Cancel of a step inside a Settings card. */
export function StepActions({
  pending,
  label,
  pendingLabel,
  onCancel,
}: {
  pending: boolean
  label: string
  pendingLabel: string
  onCancel: () => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={pending} focusableWhenDisabled>
        {pending && <Spinner data-icon="inline-start" aria-hidden="true" />}
        {pending ? pendingLabel : label}
      </Button>
      <Button type="button" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  )
}

/**
 * Asks for the user's password before a step that needs it, such as setting
 * up two-step login (#210) or linking Telegram (#401). `confirm` sends it;
 * a wrong one is said under the field, any other error above it.
 */
export function ConfirmPasswordForm<T>({
  id,
  confirm,
  submitLabel,
  errorText = formErrorFrom,
  onConfirmed,
  onCancel,
}: {
  /** Of the field: unique on the page, where two such forms may be open. */
  id: string
  confirm: UseMutationResult<T, Error, string>
  submitLabel: string
  errorText?: (error: Error) => string
  onConfirmed: (data: T) => void
  onCancel: () => void
}) {
  const form = useAuthForm({
    [id]: (value: string) => (value ? null : "Enter your password."),
  })
  const [formError, setFormError] = useState<string | null>(null)

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (!form.validateAll()) return
    confirm.mutate(form.values[id], {
      onSuccess: onConfirmed,
      onError(error) {
        if (error instanceof ApiError && error.code === "wrong_password") {
          form.showErrors({ [id]: WRONG_PASSWORD })
          return
        }
        setFormError(errorText(error))
      },
    })
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-label="Confirm your password">
      <FieldGroup className="gap-3 sm:max-w-sm">
        <FormErrorAlert message={formError} />
        <Field data-invalid={!!form.errors[id] || undefined}>
          <FieldLabel htmlFor={id}>Your password</FieldLabel>
          <PasswordInput
            autoFocus
            autoComplete="current-password"
            {...form.field(id)}
          />
          <FieldError id={`${id}-error`}>{form.errors[id]}</FieldError>
        </Field>
        <StepActions
          pending={confirm.isPending}
          label={submitLabel}
          pendingLabel="Checking…"
          onCancel={onCancel}
        />
      </FieldGroup>
    </form>
  )
}
