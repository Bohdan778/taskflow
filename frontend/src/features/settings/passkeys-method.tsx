import { KeyRoundIcon } from "lucide-react"
import { useEffect, useId, useRef, useState, type FormEvent } from "react"

import { Alert, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { isAlreadyOnDevice, passkeysSupported } from "@/features/auth/passkeys"
import { useMfaStatus } from "@/features/settings/mfa-api"
import {
  MfaConfirmForm,
  needsConfirmation,
} from "@/features/settings/mfa-confirm-form"
import {
  type Passkey,
  type SignInMethods,
  useAddPasskey,
  useRemovePasskey,
} from "@/features/settings/sign-in-methods-api"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"

const NAME_MAX = 64

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
})

function day(value: string): string {
  return dateFormat.format(new Date(value))
}

function addError(error: unknown): string {
  if (isAlreadyOnDevice(error)) {
    return "This device already has a passkey for your account."
  }
  if (error instanceof DOMException) {
    if (error.name === "SecurityError") {
      return "Passkeys do not work on this address. Open TaskFlow on its own domain."
    }
    return "Your browser could not make a passkey. Try again."
  }
  if (error instanceof ApiError && error.code === "invalid_passkey_ceremony") {
    return "Adding the passkey took too long. Try again."
  }
  return describeError(error)
}

/**
 * Passkeys in Settings → Sign-in methods (#211): the list with names and
 * dates, adding one (the browser's dialog makes it in the password manager,
 * phone or security key the user picks), and removing one, except the
 * account's last way in.
 */
export function PasskeysMethod({ methods }: { methods: SignInMethods }) {
  const nameId = useId()
  const [name, setName] = useState("")
  const [added, setAdded] = useState<string | null>(null)
  const add = useAddPasskey()
  const mfaOn = useMfaStatus().data?.enabled === true
  const [confirming, setConfirming] = useState(false)
  const supported = passkeysSupported()
  const otherWayIn = methods.password || methods.google !== null
  // A removed passkey's row goes with its dialog, and focus would fall to
  // <body>: it moves to Add a passkey once the list shows the removal.
  const addButton = useRef<HTMLButtonElement>(null)
  const focusAdd = useRef(false)
  const count = methods.passkeys.length
  useEffect(() => {
    if (!focusAdd.current) return
    focusAdd.current = false
    addButton.current?.focus()
  }, [count])

  function onAdded(passkey: Passkey | null) {
    setConfirming(false)
    if (!passkey) return
    setName("")
    setAdded(`${passkey.name} added. You can sign in with it now.`)
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setAdded(null)
    // With two-step login on, the password or a code first (#395).
    if (mfaOn) {
      add.reset()
      setConfirming(true)
      return
    }
    add.mutate(
      { name },
      {
        onSuccess: onAdded,
        onError: (error) => {
          if (needsConfirmation(error)) setConfirming(true)
        },
      }
    )
  }

  return (
    <div className="flex flex-col items-start gap-3">
      <h3 className="font-medium">Passkeys</h3>
      <p className="text-sm text-muted-foreground">
        Sign in with your fingerprint, face or device PIN instead of a password.
        A passkey is kept by your password manager, phone or security key, and
        works only on TaskFlow.
      </p>
      {methods.passkeys.length > 0 && (
        <ul aria-label="Your passkeys" className="flex w-full flex-col gap-2">
          {methods.passkeys.map((passkey) => (
            <PasskeyRow
              key={passkey.id}
              passkey={passkey}
              removable={otherWayIn || methods.passkeys.length > 1}
              onRemoving={() => (focusAdd.current = true)}
            />
          ))}
        </ul>
      )}
      {supported && confirming ? (
        <MfaConfirmForm
          id="passkey_confirm"
          codeDescription="A backup code is used up even if you then cancel adding."
          label="Confirm adding a passkey"
          intro="Two-step login is on, so adding a passkey takes your password or a code. The passkey then signs you in without the code."
          submitLabel="Add a passkey"
          pendingLabel="Adding…"
          pending={add.isPending}
          confirm={(confirm, onError) =>
            add.mutate({ name, confirm }, { onSuccess: onAdded, onError })
          }
          // The browser's errors, and the server's after the check, show
          // below as without two-step login.
          onOtherError={() => setConfirming(false)}
          onCancel={() => {
            add.reset()
            setConfirming(false)
          }}
        />
      ) : supported ? (
        <form
          onSubmit={onSubmit}
          aria-label="Add a passkey"
          className="flex w-full flex-col gap-3 sm:flex-row sm:items-end"
        >
          <Field className="sm:max-w-xs">
            <FieldLabel htmlFor={nameId}>Name (optional)</FieldLabel>
            <Input
              id={nameId}
              value={name}
              maxLength={NAME_MAX}
              placeholder="Work laptop"
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Button
            ref={addButton}
            type="submit"
            variant="outline"
            disabled={add.isPending}
          >
            {add.isPending ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <KeyRoundIcon data-icon="inline-start" aria-hidden="true" />
            )}
            Add a passkey
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">
          This browser cannot make passkeys.
        </p>
      )}
      {add.isError && !confirming && (
        <Alert variant="destructive">
          <AlertTitle>{addError(add.error)}</AlertTitle>
        </Alert>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {added}
      </p>
    </div>
  )
}

function PasskeyRow({
  passkey,
  removable,
  onRemoving,
}: {
  passkey: Passkey
  removable: boolean
  /** Before the removal, which unmounts the row. */
  onRemoving: () => void
}) {
  const [asking, setAsking] = useState(false)
  const remove = useRemovePasskey()

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex items-center gap-2 font-medium break-all">
          {passkey.name}
          {passkey.backed_up && <Badge variant="secondary">Synced</Badge>}
        </span>
        <span className="text-sm text-muted-foreground">
          Added {day(passkey.created_at)}
          {" · "}
          {passkey.last_used_at
            ? `Last used ${day(passkey.last_used_at)}`
            : "Not used yet"}
        </span>
      </div>
      {removable ? (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Remove ${passkey.name}`}
          onClick={() => setAsking(true)}
        >
          Remove
        </Button>
      ) : (
        <span className="text-sm text-muted-foreground">
          Your only way to sign in
        </span>
      )}
      <AlertDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setAsking(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {passkey.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It will no longer sign you in. Your password manager or key still
              keeps it until you delete it there.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {remove.error && (
            <Alert variant="destructive">
              <AlertTitle>{describeError(remove.error)}</AlertTitle>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                onRemoving()
                remove.mutate(passkey.id, { onSuccess: () => setAsking(false) })
              }}
            >
              {remove.isPending && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  )
}
