import { useEffect, useId, useState, type FormEvent } from "react"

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
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { FormErrorAlert } from "@/features/auth/form-parts"
import { NewPasswordHelp } from "@/features/auth/new-password-help"
import { PasswordInput } from "@/features/auth/password-input"
import { useAuthForm } from "@/features/auth/use-auth-form"
import { useCurrentUser } from "@/features/auth/session"
import {
  formErrorFrom,
  validateNewPassword,
  validateRepeat,
} from "@/features/auth/validation"
import {
  useChangePassword,
  useLogoutEverywhere,
} from "@/features/settings/security-api"
import { useSignInMethods } from "@/features/settings/sign-in-methods-api"
import { ApiError, bodyFieldError, describeError } from "@/lib/api/errors"

const WRONG_PASSWORD = "This is not your current password."

/**
 * The password and the sessions (#237): change the password, which logs out
 * every other device, or log out of every device at once.
 */
export function SecurityCard() {
  const titleId = useId()
  const [changed, setChanged] = useState(false)
  // A new form after a change: the fields start empty, not with the
  // passwords that were just sent.
  const [formKey, setFormKey] = useState(0)
  // A user who signs in with Google only has no password to change (#209):
  // Sign-in methods sets one. Until that is known, the form shows.
  const noPassword = useSignInMethods().data?.password === false

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          Password and sessions
        </CardTitle>
        <CardDescription>
          Changing the password logs you out on every other device and
          disconnects Telegram, Google Calendar, Google sign-in and passkeys.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {noPassword ? (
          <p className="text-sm text-muted-foreground">
            Your account has no password yet. Set one under Sign-in methods.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <ChangePasswordForm
              key={formKey}
              focusOnMount={changed}
              onSubmit={() => setChanged(false)}
              onChanged={() => {
                setFormKey((key) => key + 1)
                setChanged(true)
              }}
            />
            {/* Outside the form that is remounted after a change, so the live
              region is already there when its text appears. */}
            <p role="status" className="text-sm text-muted-foreground">
              {changed && "Password changed. Other devices are logged out."}
            </p>
          </div>
        )}
        <Separator />
        <LogoutEverywhere />
      </CardContent>
    </Card>
  )
}

function ChangePasswordForm({
  focusOnMount,
  onSubmit: onSend,
  onChanged,
}: {
  /** Put the focus on the first field once shown: the form was remounted
   * after a change, and the button that had the focus is gone. */
  focusOnMount: boolean
  onSubmit: () => void
  onChanged: () => void
}) {
  // The same rules as at registration (#207): not one holding the email.
  const email = useCurrentUser().data?.email ?? ""
  const form = useAuthForm(
    {
      current_password: (value: string) =>
        value ? null : "Enter your current password.",
      new_password: (value: string) => validateNewPassword(value, email),
      confirm_password: validateRepeat(
        "new_password",
        "Repeat the new password."
      ),
    },
    {},
    { rechecks: { new_password: ["confirm_password"] } }
  )
  const [formError, setFormError] = useState<string | null>(null)
  const change = useChangePassword()

  useEffect(() => {
    if (focusOnMount) document.getElementById("current_password")?.focus()
    // Only on mount: a remount after a change is the one moment to move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    onSend()
    if (!form.validateAll()) return
    change.mutate(
      {
        current_password: form.values.current_password,
        new_password: form.values.new_password,
      },
      {
        onSuccess: onChanged,
        onError(error) {
          if (error instanceof ApiError && error.code === "wrong_password") {
            form.showErrors({ current_password: WRONG_PASSWORD })
            return
          }
          const newError = bodyFieldError(error, "new_password")
          if (newError) {
            form.showErrors({ new_password: newError })
            return
          }
          setFormError(formErrorFrom(error))
        },
      }
    )
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="Change password"
      className="flex flex-col gap-3"
    >
      <FieldGroup className="gap-3 sm:max-w-sm">
        <FormErrorAlert message={formError} />
        <Field data-invalid={!!form.errors.current_password || undefined}>
          <FieldLabel htmlFor="current_password">Current password</FieldLabel>
          <PasswordInput
            autoComplete="current-password"
            {...form.field("current_password")}
          />
          {form.errors.current_password && (
            <FieldError id="current_password-error">
              {form.errors.current_password}
            </FieldError>
          )}
        </Field>
        <Field data-invalid={!!form.errors.new_password || undefined}>
          <FieldLabel htmlFor="new_password">New password</FieldLabel>
          <PasswordInput
            autoComplete="new-password"
            {...form.field("new_password", { hintId: "new_password-rules" })}
          />
          {form.errors.new_password && (
            <FieldError id="new_password-error">
              {form.errors.new_password}
            </FieldError>
          )}
          <NewPasswordHelp
            password={form.values.new_password}
            email={email}
            rulesId="new_password-rules"
          />
        </Field>
        <Field data-invalid={!!form.errors.confirm_password || undefined}>
          <FieldLabel htmlFor="confirm_password">
            Repeat the new password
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
      </FieldGroup>
      <div>
        <Button type="submit" disabled={change.isPending} focusableWhenDisabled>
          {change.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          {change.isPending ? "Changing…" : "Change password"}
        </Button>
      </div>
    </form>
  )
}

function LogoutEverywhere() {
  const [asking, setAsking] = useState(false)
  const logout = useLogoutEverywhere()
  const descriptionId = useId()

  return (
    <div className="flex flex-col items-start gap-2">
      <p id={descriptionId} className="text-sm text-muted-foreground">
        Lost a device or signed in somewhere you no longer use? End every
        session, this one included.
      </p>
      <Button
        variant="outline"
        aria-describedby={descriptionId}
        onClick={() => {
          logout.reset()
          setAsking(true)
        }}
      >
        Log out of all devices
      </Button>
      <AlertDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open && !logout.isPending) setAsking(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Log out of all devices?</AlertDialogTitle>
            <AlertDialogDescription>
              Every device, this one included, will need to log in again, and
              Telegram and Google Calendar will be disconnected. If you have a
              password, Google sign-in is removed too, and the password stays
              the same. Passkeys are removed unless they are your only way to
              sign in.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {logout.error && (
            <Alert variant="destructive">
              <AlertTitle>{describeError(logout.error)}</AlertTitle>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Stay logged in</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={logout.isPending}
              focusableWhenDisabled
              onClick={() => logout.mutate()}
            >
              {logout.isPending && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {logout.isPending ? "Logging out…" : "Log out everywhere"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
