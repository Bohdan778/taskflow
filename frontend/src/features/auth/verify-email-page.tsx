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
 * with the link's token, whether or not someone is logged in here.
 */
export function VerifyEmailPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { token: session } = useSession()
  // The token being confirmed. A newer link opened in the same tab changes
  // only the hash, which does not load the page again: its token is
  // confirmed in turn. Each is sent once (StrictMode runs the effect twice),
  // then the address loses it, since it works once.
  const [token, setToken] = useState(() => tokenFromHash(location.hash))
  const [hashSeen, setHashSeen] = useState(location.hash)
  const { pathname, search, hash } = location
  if (hash && hash !== hashSeen) {
    // Set while rendering, not in an effect: React renders again at once.
    setHashSeen(hash)
    const fresh = tokenFromHash(hash)
    if (fresh !== null) setToken(fresh)
  }
  const sent = useRef<string | null>(null)

  const verify = useMutation({
    mutationFn: async (value: string) => {
      await api.POST("/api/v1/auth/verify-email", { body: { token: value } })
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: currentUserQueryKey }),
  })
  const { mutate } = verify

  useEffect(() => {
    if (token !== null && sent.current !== token) {
      sent.current = token
      mutate(token)
    }
    if (hash) void navigate({ pathname, search }, { replace: true })
  }, [token, hash, pathname, search, mutate, navigate])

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
