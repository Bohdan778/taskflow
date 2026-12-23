import { FormErrorAlert } from "@/features/auth/form-parts"
import { Button } from "@/components/ui/button"
import { FieldSeparator } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import {
  useGoogleSignInEnabled,
  useStartGoogleSignIn,
} from "@/features/auth/google-sign-in"
import { describeError } from "@/lib/api/errors"

/** Google's "G" in its four colors, as its brand rules ask (#209). */
export function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className="size-4">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}

/**
 * "Continue with Google" under the login and register forms (#209), after an
 * "or". Shown only when the server signs in with Google. Google's page signs
 * in an account that exists and signs up one that does not, so both pages
 * offer the same button.
 */
export function GoogleSignIn({ from }: { from: string | null }) {
  const enabled = useGoogleSignInEnabled()
  const start = useStartGoogleSignIn("login")
  if (!enabled) return null
  return (
    <>
      <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">
        or
      </FieldSeparator>
      <FormErrorAlert
        message={start.isError ? describeError(start.error) : null}
      />
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={start.isPending}
        onClick={() => start.mutate({ from })}
      >
        {start.isPending ? <Spinner /> : <GoogleLogo />}
        Continue with Google
      </Button>
    </>
  )
}
