import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { Link, useLocation, useNavigate } from "react-router"

import { buttonVariants } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { AuthCard } from "@/features/auth/auth-card"
import { FormErrorAlert, FormNotice } from "@/features/auth/form-parts"
import { tokenFromHash } from "@/features/auth/mail"
import { currentUserQueryKey, useSession } from "@/features/auth/session"
import { formErrorFrom } from "@/features/auth/validation"
import { api, ApiError } from "@/lib/api"

/**
 * Opened from the link of a confirmation email (#208): confirms the address
 * with the link's token, whether or not someone is logged in here. The
 * token is sent once, though StrictMode runs the effect twice, since it
 * works once. The address bar then loses it.
 */
export function VerifyEmailPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { token: session } = useSession()
  const [token] = useState(() => tokenFromHash(location.hash))
  const sent = useRef(false)

  const verify = useMutation({
    mutationFn: async (value: string) => {
      await api.POST("/api/v1/auth/verify-email", { body: { token: value } })
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: currentUserQueryKey }),
  })
  const { mutate } = verify

  useEffect(() => {
    if (token === null || sent.current) return
    sent.current = true
    mutate(token)
    // The token is used up: keep it out of the history entry.
    void navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true }
    )
  }, [token, mutate, navigate, location.pathname, location.search])

  const invalid =
    token === null ||
    (verify.error instanceof ApiError && verify.error.code === "invalid_token")
  const next = session ? (
    <Link to="/" className={buttonVariants({ size: "lg" })}>
      Go to TaskFlow
    </Link>
  ) : (
    <Link to="/login" className={buttonVariants({ size: "lg" })}>
      Log in
    </Link>
  )

  let body
  if (verify.isSuccess) {
    body = <FormNotice message="Your email is confirmed. Thank you!" />
  } else if (invalid) {
    body = (
      <FormErrorAlert
        message={
          session
            ? "This link is invalid or has expired: each link works once, and a newer email replaces it. Send a new one from the banner at the top of TaskFlow."
            : "This link is invalid or has expired: each link works once, and a newer email replaces it. Log in to send a new one."
        }
      />
    )
  } else if (verify.isError) {
    body = <FormErrorAlert message={formErrorFrom(verify.error)} />
  } else {
    body = (
      <p
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner aria-hidden="true" />
        Confirming your email…
      </p>
    )
  }

  return (
    <AuthCard
      title="Confirm email"
      description="The link from your TaskFlow email."
      footer={next}
    >
      {body}
    </AuthCard>
  )
}
