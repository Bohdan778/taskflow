import { useId, useRef, useState, type FormEvent } from "react"
import { useLocation } from "react-router"

import { QueryState } from "@/components/query-state"
import { Alert, AlertTitle } from "@/components/ui/alert"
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
import { GoogleLogo } from "@/features/auth/google-button"
import type { GoogleLinkedState } from "@/features/auth/google-sign-in-callback-page"
import { useStartGoogleSignIn } from "@/features/auth/google-sign-in"
import { NewPasswordHelp } from "@/features/auth/new-password-help"
import { PasswordInput } from "@/features/auth/password-input"
import { useCurrentUser } from "@/features/auth/session"
import { useAuthForm } from "@/features/auth/use-auth-form"
import {
  formErrorFrom,
  validateNewPassword,
  validateRepeat,
} from "@/features/auth/validation"
import {
  DisconnectButton,
  useFocusAfterDisconnect,
} from "@/features/settings/disconnect-button"
import { GoogleInBrowser } from "@/features/settings/google-in-browser"
import { useMfaStatus } from "@/features/settings/mfa-api"
import {
  MfaConfirmForm,
  needsConfirmation,
} from "@/features/settings/mfa-confirm-form"
import { PasskeysMethod } from "@/features/settings/passkeys-method"
import {
  signInMethodsQueryKey,
  type SignInMethods,
  useRemoveGoogle,
  useSetPassword,
  useSignInMethods,
} from "@/features/settings/sign-in-methods-api"
import { bodyFieldError, describeError } from "@/lib/api/errors"
import { getMiniApp } from "@/lib/telegram/mini-app"

function linkedJustNow(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as Partial<GoogleLinkedState>).googleLinked === true
  )
}

/**
 * How the user signs in (#209): the password, which a user who signed up
 * with Google can set here, the Google account, and passkeys (#211), which
 * can be added or removed, but not removed while one is the only way in.
 */
export function SignInMethodsCard() {
  const titleId = useId()
  const methods = useSignInMethods()
  const location = useLocation()

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          Sign-in methods
        </CardTitle>
        <CardDescription>
          Log in with your email and password, with Google, or with a passkey.
          Signing in with Google does not connect Google Calendar.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <QueryState query={methods} errorTitle="Could not load sign-in methods">
          {(data) => (
            <>
              <PasswordMethod methods={data} />
              {(data.google || data.google_available) && (
                <>
                  <Separator />
                  <GoogleMethod
                    methods={data}
                    linkedJustNow={linkedJustNow(location.state)}
                  />
                </>
              )}
              <Separator />
              <PasskeysMethod methods={data} />
            </>
          )}
        </QueryState>
      </CardContent>
    </Card>
  )
}

function PasswordMethod({ methods }: { methods: SignInMethods }) {
  const [set, setSet] = useState(false)
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-medium">Password</h3>
      {methods.password ? (
        <p className="text-sm text-muted-foreground">
          You can log in with your email and password. Change it under Password
          and sessions.
        </p>
      ) : (
        <SetPasswordForm onSet={() => setSet(true)} />
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {set && "Password set. You can now log in with your email too."}
      </p>
    </div>
  )
}

function SetPasswordForm({ onSet }: { onSet: () => void }) {
  const email = useCurrentUser().data?.email ?? ""
  const form = useAuthForm(
    {
      new_password: (value: string) => validateNewPassword(value, email),
      confirm_password: validateRepeat("new_password", "Repeat the password."),
    },
    {},
    { rechecks: { new_password: ["confirm_password"] } }
  )
  const [formError, setFormError] = useState<string | null>(null)
  const setPassword = useSetPassword()

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    if (!form.validateAll()) return
    setPassword.mutate(form.values.new_password, {
      onSuccess: onSet,
      onError(error) {
        const fieldError = bodyFieldError(error, "new_password")
        if (fieldError) {
          form.showErrors({ new_password: fieldError })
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
      aria-label="Set a password"
      className="flex flex-col gap-3"
    >
      <p className="text-sm text-muted-foreground">
        Your account has no password. Set one to log in with your email too.
      </p>
      <FieldGroup className="gap-3 sm:max-w-sm">
        <FormErrorAlert message={formError} />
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
            Repeat the password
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
        <Button
          type="submit"
          disabled={setPassword.isPending}
          focusableWhenDisabled
        >
          {setPassword.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          {setPassword.isPending ? "Setting…" : "Set password"}
        </Button>
      </div>
    </form>
  )
}

function GoogleMethod({
  methods,
  linkedJustNow,
}: {
  methods: SignInMethods
  linkedJustNow: boolean
}) {
  const focusAddRef = useRef(false)
  const addButton = useFocusAfterDisconnect(focusAddRef)
  const add = useStartGoogleSignIn("link")
  const remove = useRemoveGoogle()
  const mfaOn = useMfaStatus().data?.enabled === true
  const [confirming, setConfirming] = useState(false)
  const onlyWayIn = !methods.password && methods.passkeys.length === 0

  return (
    <div className="flex flex-col items-start gap-3">
      <h3 className="font-medium">Google</h3>
      {methods.google ? (
        <>
          <p className="text-sm">
            Signs in as{" "}
            <span className="font-medium">
              {methods.google.email ?? "your Google account"}
            </span>
            .
          </p>
          {onlyWayIn ? (
            <p className="text-sm text-muted-foreground">
              Google is your only way to sign in. Set a password or add a
              passkey before you remove it.
            </p>
          ) : (
            <DisconnectButton
              service="Google sign-in"
              description={
                methods.password
                  ? "This Google account will no longer sign you in. Your password still logs in."
                  : "This Google account will no longer sign you in. Your passkeys still sign in."
              }
              disconnect={remove}
              focusConnectRef={focusAddRef}
            />
          )}
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Add a Google account to sign in with it instead of the password.
          </p>
          {add.isError && !confirming && (
            <Alert variant="destructive">
              <AlertTitle>{describeError(add.error)}</AlertTitle>
            </Alert>
          )}
          {getMiniApp() ? (
            <GoogleInBrowser
              ref={addButton}
              label="Add Google in the browser"
              queryKey={signInMethodsQueryKey}
            />
          ) : confirming ? (
            <MfaConfirmForm
              id="google_confirm"
              codeDescription="A backup code is used up even if you then cancel adding."
              label="Confirm adding Google"
              intro="Two-step login is on, so adding Google takes your password or a code. Google then signs you in without the code."
              submitLabel="Add Google"
              pendingLabel="Opening Google…"
              pending={add.isPending}
              confirm={(confirm, onError) =>
                add.mutate({ confirm }, { onError })
              }
              onCancel={() => {
                add.reset()
                setConfirming(false)
              }}
            />
          ) : (
            <Button
              ref={addButton}
              variant="outline"
              disabled={add.isPending}
              onClick={() => {
                // With two-step login on, the password or a code first (#395).
                if (mfaOn) {
                  add.reset()
                  setConfirming(true)
                  return
                }
                add.mutate(
                  {},
                  {
                    onError: (error) => {
                      if (needsConfirmation(error)) setConfirming(true)
                    },
                  }
                )
              }}
            >
              {add.isPending ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <GoogleLogo />
              )}
              Add Google
            </Button>
          )}
        </>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {linkedJustNow &&
          methods.google &&
          "Google added. You can sign in with it now."}
      </p>
    </div>
  )
}
