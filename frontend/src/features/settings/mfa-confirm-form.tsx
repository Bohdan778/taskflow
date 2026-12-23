import { useState, type FormEvent, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { FormErrorAlert } from "@/features/auth/form-parts"
import { PasswordInput } from "@/features/auth/password-input"
import { useAuthForm } from "@/features/auth/use-auth-form"
import { formErrorFrom, WRONG_PASSWORD } from "@/features/auth/validation"
import { StepActions } from "@/features/settings/confirm-password-form"
import type { MfaConfirm } from "@/features/settings/mfa-api"
import { ApiError } from "@/lib/api"

/** The server asks for the password or a code: two-step login was turned
 * on since this page last asked (#395). */
export function needsConfirmation(error: unknown): boolean {
  return error instanceof ApiError && error.code === "mfa_confirmation_required"
}

export const WRONG_CODE = "This code is incorrect or was already used."

type Props = {
  /** Of the field: unique on the page, where two such forms may be open. */
  id: string
  /** The form's accessible name. */
  label: string
  intro?: ReactNode
  description?: ReactNode
  /** Under the field while it takes a code. */
  codeDescription?: ReactNode
  submitLabel: string
  pendingLabel: string
  pending: boolean
  /** Sends the password or the code; `onError` puts a wrong one under the
   * field and any other error above it, or hands it to `onOtherError`. */
  confirm: (body: MfaConfirm, onError: (error: Error) => void) => void
  onOtherError?: (error: Error) => void
  onCancel: () => void
}

/**
 * Asks for the password, or a code of the authenticator app or a backup
 * code, before a step that two-step login guards (#210): turning it off,
 * new backup codes, and adding a passkey or Google (#395).
 */
export function MfaConfirmForm(props: Props) {
  const [byCode, setByCode] = useState(false)
  // A new form for the other way, so the field starts empty.
  return (
    <Form
      key={String(byCode)}
      {...props}
      byCode={byCode}
      onSwitch={() => setByCode((on) => !on)}
    />
  )
}

function Form({
  id,
  label,
  intro,
  description,
  codeDescription,
  submitLabel,
  pendingLabel,
  pending,
  confirm,
  onOtherError,
  onCancel,
  byCode,
  onSwitch,
}: Props & { byCode: boolean; onSwitch: () => void }) {
  const form = useAuthForm({
    [id]: (value: string) =>
      value.trim() ? null : byCode ? "Enter a code." : "Enter your password.",
  })
  const [formError, setFormError] = useState<string | null>(null)

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (!form.validateAll()) return
    const value = form.values[id]
    const body: MfaConfirm = byCode
      ? { code: value.trim() }
      : { password: value }
    confirm(body, (error: Error) => {
      if (error instanceof ApiError && error.code === "wrong_password") {
        form.showErrors({ [id]: WRONG_PASSWORD })
        return
      }
      if (error instanceof ApiError && error.code === "wrong_code") {
        form.showErrors({ [id]: WRONG_CODE })
        return
      }
      if (onOtherError) onOtherError(error)
      else setFormError(formErrorFrom(error))
    })
  }

  const fieldLabel = byCode
    ? "Code from the app, or a backup code"
    : "Your password"
  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label={label}
      className="flex w-full flex-col gap-3"
    >
      {intro && <p className="text-sm text-muted-foreground">{intro}</p>}
      <FieldGroup className="gap-3 sm:max-w-sm">
        <FormErrorAlert message={formError} />
        <Field data-invalid={!!form.errors[id] || undefined}>
          <FieldLabel htmlFor={id}>{fieldLabel}</FieldLabel>
          {byCode ? (
            <Input
              type="text"
              autoFocus
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              {...form.field(id)}
            />
          ) : (
            <PasswordInput
              autoFocus
              autoComplete="current-password"
              {...form.field(id)}
            />
          )}
          {description && <FieldDescription>{description}</FieldDescription>}
          {byCode && codeDescription && (
            <FieldDescription>{codeDescription}</FieldDescription>
          )}
          <FieldError id={`${id}-error`}>{form.errors[id]}</FieldError>
        </Field>
        <div>
          <Button
            type="button"
            variant="link"
            className="px-0"
            onClick={onSwitch}
          >
            {byCode ? "Use the password instead" : "Use a code instead"}
          </Button>
        </div>
        <StepActions
          pending={pending}
          label={submitLabel}
          pendingLabel={pendingLabel}
          onCancel={onCancel}
        />
      </FieldGroup>
    </form>
  )
}
