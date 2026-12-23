import { useId, useState, type FormEvent, type ReactNode } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { FormErrorAlert } from "@/features/auth/form-parts"
import { PasswordInput } from "@/features/auth/password-input"
import { useAuthForm } from "@/features/auth/use-auth-form"
import { formErrorFrom } from "@/features/auth/validation"
import {
  type MfaConfirm,
  type MfaSetup,
  useDisableMfa,
  useEnableMfa,
  useMfaStatus,
  useNewBackupCodes,
  useStartMfaSetup,
} from "@/features/settings/mfa-api"
import { QrCode } from "@/features/settings/qr-code"
import { useSignInMethods } from "@/features/settings/sign-in-methods-api"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
})

const WRONG_PASSWORD = "This is not your password."
const WRONG_CODE = "This code is incorrect or was already used."

function validateCode(value: string): string | null {
  const typed = value.replace(/[\s-]/g, "")
  if (!typed) return "Enter the code."
  return /^\d{6}$/.test(typed) ? null : "The code has 6 digits."
}

/** What the card shows below its description. */
type Step =
  | { kind: "idle" }
  | { kind: "password" }
  | { kind: "scan"; setup: MfaSetup }
  | { kind: "codes"; codes: string[] }
  | { kind: "confirm"; action: "disable" | "codes" }

/**
 * Two-step login in Settings (#210): set up an authenticator app (password,
 * QR code, a code from the app), see and renew the backup codes, turn it
 * off. A user who signs in with Google only sets a password first: Google
 * sign-in skips the code anyway.
 */
export function TwoFactorCard() {
  const titleId = useId()
  const status = useMfaStatus()
  const noPassword = useSignInMethods().data?.password === false
  const [step, setStep] = useState<Step>({ kind: "idle" })
  const [done, setDone] = useState<string | null>(null)

  function finish(message: string | null) {
    setStep({ kind: "idle" })
    setDone(message)
  }

  let body: ReactNode
  if (status.isPending) {
    body = <Spinner aria-label="Loading" />
  } else if (status.isError) {
    body = (
      <p className="text-sm text-destructive">{describeError(status.error)}</p>
    )
  } else if (step.kind === "password") {
    body = (
      <PasswordStep
        onCancel={() => finish(null)}
        onStarted={(setup) => setStep({ kind: "scan", setup })}
      />
    )
  } else if (step.kind === "scan") {
    body = (
      <ScanStep
        setup={step.setup}
        onCancel={() => finish(null)}
        onExpired={() => setStep({ kind: "password" })}
        onEnabled={(codes) => setStep({ kind: "codes", codes })}
      />
    )
  } else if (step.kind === "codes") {
    body = (
      <BackupCodesList
        codes={step.codes}
        onDone={() => finish("Two-step login is on.")}
      />
    )
  } else if (step.kind === "confirm") {
    body = (
      <ConfirmStep
        action={step.action}
        onCancel={() => finish(null)}
        onDisabled={() => finish("Two-step login is off.")}
        onCodes={(codes) => setStep({ kind: "codes", codes })}
      />
    )
  } else if (status.data.enabled) {
    // Before available: without the key, the password still turns it off.
    const left = status.data.backup_codes_left
    body = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          On since{" "}
          {status.data.enabled_at &&
            dateFormat.format(new Date(status.data.enabled_at))}
          . {left} backup {left === 1 ? "code" : "codes"} left.
          {left <= 3 && " Make new ones before they run out."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setDone(null)
              setStep({ kind: "confirm", action: "codes" })
            }}
          >
            New backup codes
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setDone(null)
              setStep({ kind: "confirm", action: "disable" })
            }}
          >
            Turn off
          </Button>
        </div>
      </div>
    )
  } else if (!status.data.available) {
    body = (
      <p className="text-sm text-muted-foreground">
        This server cannot set up two-step login yet: it needs
        CREDENTIALS_ENCRYPTION_KEY.
      </p>
    )
  } else if (noPassword) {
    body = (
      <p className="text-sm text-muted-foreground">
        Your account has no password yet: Google signs you in with its own
        two-step check. To use an authenticator app with a password, set one
        under Sign-in methods first.
      </p>
    )
  } else {
    body = (
      <div>
        <Button
          onClick={() => {
            setDone(null)
            setStep({ kind: "password" })
          }}
        >
          Turn on
        </Button>
      </div>
    )
  }

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle
          id={titleId}
          role="heading"
          aria-level={2}
          className="flex items-center gap-2"
        >
          Two-step login
          {status.data?.enabled && <Badge variant="secondary">On</Badge>}
        </CardTitle>
        <CardDescription>
          After the password, logging in also asks for a code from an
          authenticator app on your phone, such as Google Authenticator, Authy
          or 1Password. Passkeys and Google sign-in do not ask for it.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {body}
        <p role="status" className="text-sm text-muted-foreground">
          {done}
        </p>
      </CardContent>
    </Card>
  )
}

function Actions({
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

function PasswordStep({
  onCancel,
  onStarted,
}: {
  onCancel: () => void
  onStarted: (setup: MfaSetup) => void
}) {
  const form = useAuthForm({
    mfa_password: (value: string) => (value ? null : "Enter your password."),
  })
  const [formError, setFormError] = useState<string | null>(null)
  const start = useStartMfaSetup()

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (!form.validateAll()) return
    start.mutate(form.values.mfa_password, {
      onSuccess: onStarted,
      onError(error) {
        if (error instanceof ApiError && error.code === "wrong_password") {
          form.showErrors({ mfa_password: WRONG_PASSWORD })
          return
        }
        setFormError(formErrorFrom(error))
      },
    })
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-label="Confirm your password">
      <FieldGroup className="gap-3 sm:max-w-sm">
        <FormErrorAlert message={formError} />
        <Field data-invalid={!!form.errors.mfa_password || undefined}>
          <FieldLabel htmlFor="mfa_password">Your password</FieldLabel>
          <PasswordInput
            autoFocus
            autoComplete="current-password"
            {...form.field("mfa_password")}
          />
          <FieldError id="mfa_password-error">
            {form.errors.mfa_password}
          </FieldError>
        </Field>
        <Actions
          pending={start.isPending}
          label="Continue"
          pendingLabel="Checking…"
          onCancel={onCancel}
        />
      </FieldGroup>
    </form>
  )
}

function ScanStep({
  setup,
  onCancel,
  onExpired,
  onEnabled,
}: {
  setup: MfaSetup
  onCancel: () => void
  onExpired: () => void
  onEnabled: (codes: string[]) => void
}) {
  const keyId = useId()
  const form = useAuthForm({ mfa_code: validateCode })
  const [formError, setFormError] = useState<string | null>(null)
  const enable = useEnableMfa()
  // Groups of four, as apps show a key, easier to type by hand.
  const key = setup.secret.match(/.{1,4}/g)?.join(" ") ?? setup.secret

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (!form.validateAll()) return
    enable.mutate(form.values.mfa_code.replace(/\s/g, ""), {
      onSuccess: onEnabled,
      onError(error) {
        if (error instanceof ApiError && error.code === "wrong_code") {
          form.showErrors({
            mfa_code:
              "This code is incorrect. Check that the phone's clock is right.",
          })
          return
        }
        if (error instanceof ApiError && error.code === "mfa_setup_expired") {
          onExpired()
          return
        }
        setFormError(formErrorFrom(error))
      },
    })
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="Set up the authenticator app"
      className="flex flex-col gap-4"
    >
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
        <li>Open your authenticator app and add an account.</li>
        <li>Scan this QR code, or type the key below it.</li>
        <li>Enter the 6-digit code the app shows for TaskFlow.</li>
      </ol>
      <div className="flex flex-col items-start gap-2">
        <QrCode
          value={setup.otpauth_uri}
          label="QR code for your authenticator app"
        />
        <p id={keyId} className="text-sm text-muted-foreground">
          Key:{" "}
          <code className="font-mono text-foreground select-all">{key}</code>
        </p>
      </div>
      <FieldGroup className="gap-3 sm:max-w-sm">
        <FormErrorAlert message={formError} />
        <Field data-invalid={!!form.errors.mfa_code || undefined}>
          <FieldLabel htmlFor="mfa_code">Code from the app</FieldLabel>
          <Input
            type="text"
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={7}
            {...form.field("mfa_code")}
          />
          <FieldError id="mfa_code-error">{form.errors.mfa_code}</FieldError>
        </Field>
        <Actions
          pending={enable.isPending}
          label="Turn on"
          pendingLabel="Turning on…"
          onCancel={onCancel}
        />
      </FieldGroup>
    </form>
  )
}

function BackupCodesList({
  codes,
  onDone,
}: {
  codes: string[]
  onDone: () => void
}) {
  const listId = useId()
  const [copied, setCopied] = useState(false)
  const text = codes.join("\n") + "\n"

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
    const link = document.createElement("a")
    link.href = url
    link.download = "taskflow-backup-codes.txt"
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="flex flex-col items-start gap-3">
      <p id={listId} className="text-sm">
        Save these backup codes somewhere safe, such as your password manager.
        Each signs in once if you lose your phone. They are shown only now.
      </p>
      <ul
        aria-labelledby={listId}
        className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md border p-3 font-mono text-sm"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void copy()}>
          Copy
        </Button>
        <Button variant="outline" onClick={download}>
          Download
        </Button>
        <Button onClick={onDone}>I saved them</Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {copied && "Copied."}
      </p>
    </div>
  )
}

function ConfirmStep(props: {
  action: "disable" | "codes"
  onCancel: () => void
  onDisabled: () => void
  onCodes: (codes: string[]) => void
}) {
  const [byCode, setByCode] = useState(false)
  // A new form for the other way, so the field starts empty.
  return (
    <ConfirmForm
      key={String(byCode)}
      {...props}
      byCode={byCode}
      onSwitch={() => setByCode((on) => !on)}
    />
  )
}

function ConfirmForm({
  action,
  byCode,
  onSwitch,
  onCancel,
  onDisabled,
  onCodes,
}: {
  action: "disable" | "codes"
  byCode: boolean
  onSwitch: () => void
  onCancel: () => void
  onDisabled: () => void
  onCodes: (codes: string[]) => void
}) {
  const form = useAuthForm({
    mfa_confirm: (value: string) =>
      value.trim() ? null : byCode ? "Enter a code." : "Enter your password.",
  })
  const [formError, setFormError] = useState<string | null>(null)
  const disable = useDisableMfa()
  const renew = useNewBackupCodes()
  const pending = disable.isPending || renew.isPending

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (!form.validateAll()) return
    const value = form.values.mfa_confirm
    const body: MfaConfirm = byCode
      ? { code: value.trim() }
      : { password: value }
    const onError = (error: Error) => {
      if (error instanceof ApiError && error.code === "wrong_password") {
        form.showErrors({ mfa_confirm: WRONG_PASSWORD })
        return
      }
      if (error instanceof ApiError && error.code === "wrong_code") {
        form.showErrors({ mfa_confirm: WRONG_CODE })
        return
      }
      setFormError(formErrorFrom(error))
    }
    if (action === "disable") {
      disable.mutate(body, { onSuccess: onDisabled, onError })
    } else {
      renew.mutate(body, { onSuccess: onCodes, onError })
    }
  }

  const label = byCode ? "Code from the app, or a backup code" : "Your password"
  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label={
        action === "disable"
          ? "Turn off two-step login"
          : "Make new backup codes"
      }
    >
      <FieldGroup className="gap-3 sm:max-w-sm">
        <FormErrorAlert message={formError} />
        <Field data-invalid={!!form.errors.mfa_confirm || undefined}>
          <FieldLabel htmlFor="mfa_confirm">{label}</FieldLabel>
          {byCode ? (
            <Input
              type="text"
              autoFocus
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              {...form.field("mfa_confirm")}
            />
          ) : (
            <PasswordInput
              autoFocus
              autoComplete="current-password"
              {...form.field("mfa_confirm")}
            />
          )}
          {action === "codes" && (
            <FieldDescription>
              The old backup codes stop working.
            </FieldDescription>
          )}
          <FieldError id="mfa_confirm-error">
            {form.errors.mfa_confirm}
          </FieldError>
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
        <Actions
          pending={pending}
          label={action === "disable" ? "Turn off" : "Make new codes"}
          pendingLabel={action === "disable" ? "Turning off…" : "Making…"}
          onCancel={onCancel}
        />
      </FieldGroup>
    </form>
  )
}
