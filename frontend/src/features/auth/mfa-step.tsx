import { useMutation } from "@tanstack/react-query"
import { useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { FormErrorAlert, SubmitButton } from "@/features/auth/form-parts"
import { TelegramApproval } from "@/features/auth/telegram-approval"
import { useAuthForm } from "@/features/auth/use-auth-form"
import { formErrorFrom } from "@/features/auth/validation"
import { api, ApiError } from "@/lib/api"
import { tokenStore } from "@/lib/auth/token-store"

/** What a code may look like as typed: the app's 6 digits, or a backup code
 * with or without its dash and spaces. The server has the last word. */
const APP_CODE = /^\d{6}$/
const BACKUP_CODE = /^[a-z0-9]{10}$/i

function attemptsLeft(error: ApiError): number | null {
  const details = error.details as { attempts_left?: unknown } | null
  return typeof details?.attempts_left === "number"
    ? details.attempts_left
    : null
}

/**
 * The second step of a login (#210): the password was right, and the user
 * turned two-step login on. A code of the authenticator app, or a backup
 * code, finishes the login with the pending login's token. When that login
 * has expired or is out of attempts, `onExpired` goes back to the password.
 * With `telegram` the user can confirm it in Telegram instead (#391).
 */
export function MfaStep({
  token,
  telegram,
  onExpired,
  onDenied,
  onCancel,
}: {
  token: string
  telegram: boolean
  onExpired: () => void
  onDenied: () => void
  onCancel: () => void
}) {
  const [backup, setBackup] = useState(false)
  const form = useAuthForm({
    code: (value: string) => {
      const typed = value.replace(/[\s-]/g, "")
      if (!typed) return backup ? "Enter a backup code." : "Enter the code."
      if (backup ? !BACKUP_CODE.test(typed) : !APP_CODE.test(typed)) {
        return backup
          ? "A backup code has 10 letters and digits."
          : "The code has 6 digits."
      }
      return null
    },
  })
  const [formError, setFormError] = useState<string | null>(null)

  const verify = useMutation({
    mutationFn: async (code: string) => {
      const { data } = await api.POST("/api/v1/auth/mfa/verify", {
        body: { mfa_token: token, code },
      })
      return data!
    },
    // GuestOnly sees the token and sends the user on.
    onSuccess: (data) => tokenStore.setToken(data.access_token),
    onError(error) {
      if (error instanceof ApiError && error.code === "mfa_login_expired") {
        onExpired()
        return
      }
      if (error instanceof ApiError && error.code === "wrong_code") {
        const left = attemptsLeft(error)
        if (left === 0) {
          onExpired()
          return
        }
        const message = backup
          ? "This backup code is incorrect or was already used."
          : "This code is incorrect. Check the app and try the newest code."
        form.showErrors({
          code:
            left !== null && left <= 2
              ? `${message} ${left} ${left === 1 ? "try" : "tries"} left.`
              : message,
        })
        return
      }
      setFormError(formErrorFrom(error))
    },
  })

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (!form.validateAll()) return
    verify.mutate(form.values.code.trim())
  }

  function toggleBackup() {
    setBackup((on) => !on)
    form.showErrors({})
    setFormError(null)
    document.getElementById("code")?.focus()
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-label="Two-step login">
      <FieldGroup>
        <FormErrorAlert message={formError} />
        <Field data-invalid={!!form.errors.code || undefined}>
          <FieldLabel htmlFor="code">
            {backup ? "Backup code" : "Code from your authenticator app"}
          </FieldLabel>
          <Input
            type="text"
            autoFocus
            autoComplete={backup ? "off" : "one-time-code"}
            inputMode={backup ? "text" : "numeric"}
            autoCapitalize="off"
            spellCheck={false}
            maxLength={backup ? 16 : 7}
            {...form.field("code", { hintId: "code-hint" })}
          />
          <FieldDescription id="code-hint">
            {backup
              ? "One of the backup codes you saved when you turned two-step login on. Each works once."
              : "Open the app on your phone and enter the 6-digit code for TaskFlow."}
          </FieldDescription>
          <FieldError id="code-error">{form.errors.code}</FieldError>
        </Field>
        <SubmitButton
          pending={verify.isPending}
          label="Verify"
          pendingLabel="Verifying…"
        />
        {telegram && (
          <TelegramApproval
            token={token}
            paused={verify.isPending || verify.isSuccess}
            onExpired={onExpired}
            onDenied={onDenied}
          />
        )}
        <div className="flex flex-wrap justify-between gap-2">
          <Button
            type="button"
            variant="link"
            className="px-0"
            onClick={toggleBackup}
          >
            {backup ? "Use the authenticator app" : "Use a backup code"}
          </Button>
          <Button
            type="button"
            variant="link"
            className="px-0"
            onClick={onCancel}
          >
            Back to login
          </Button>
        </div>
      </FieldGroup>
    </form>
  )
}
