import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link, Navigate, useNavigate, useSearchParams } from "react-router"

import { LoadingState } from "@/components/states"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { buttonVariants } from "@/components/ui/button"
import { AuthCard } from "@/features/auth/auth-card"
import {
  forgetGoogleSignIn,
  pendingGoogleSignIn,
  type PendingGoogleSignIn,
} from "@/features/auth/google-sign-in"
import { useSession } from "@/features/auth/session"
import { signInMethodsQueryKey } from "@/features/settings/sign-in-methods-api"
import { api } from "@/lib/api"
import { describeError } from "@/lib/api/errors"
import { tokenStore } from "@/lib/auth/token-store"
import { cn } from "cn"

/** Router state Settings reads after Google was added (#209). */
export type GoogleLinkedState = { googleLinked: true }

/**
 * Where Google sends the browser back to after signing in with it
 * (GOOGLE_LOGIN_REDIRECT_URI, #209), with a code, or with an error when the
 * user cancelled. The page passes the code on with the binding this tab
 * kept: a sign-in started in another browser does not finish here. From the
 * login or register page it logs in; from Settings it adds Google to the
 * user who is logged in.
 */
export function GoogleSignInCallbackPage() {
  const [params] = useSearchParams()
  // Read once: finishing removes it, and the page must not lose it while
  // it renders again.
  const [pending] = useState(pendingGoogleSignIn)
  const code = params.get("code")
  const state = params.get("state")
  const cancelled = !code || !state
  useEffect(() => {
    if (cancelled) forgetGoogleSignIn()
  }, [cancelled])
  if (!pending) {
    return (
      <Failed
        purpose="login"
        message="This Google sign-in was started in another browser or tab, or has already finished. Start it again."
      />
    )
  }
  if (!code || !state) {
    return (
      <Failed
        purpose={pending.purpose}
        message="Google sign-in was cancelled."
      />
    )
  }
  return pending.purpose === "login" ? (
    <FinishLogin code={code} state={state} pending={pending} />
  ) : (
    <FinishLink code={code} state={state} pending={pending} />
  )
}

type FinishProps = { code: string; state: string; pending: PendingGoogleSignIn }

/**
 * A query, not a mutation, as on the calendar's callback page: it must be
 * sent once by itself when the page opens, and a code works once. A query is
 * sent once per key however often the page mounts (twice in StrictMode).
 */
const once = {
  retry: false,
  staleTime: Infinity,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retryOnMount: false,
} as const

/**
 * The sign-ins under way, by code: the page sends each once, though it
 * mounts twice in StrictMode. Not a query: logging in empties the query
 * cache (SessionCacheReset), and a query emptied while it runs would be
 * sent again, with a code that works once.
 */
const signingIn = new Map<string, Promise<string>>()

function signInOnce(code: string, send: () => Promise<string>) {
  let promise = signingIn.get(code)
  if (!promise) {
    promise = send().finally(() => signingIn.delete(code))
    signingIn.set(code, promise)
  }
  return promise
}

function FinishLogin({ code, state, pending }: FinishProps) {
  const navigate = useNavigate()
  const [error, setError] = useState<unknown>(null)
  useEffect(() => {
    let live = true
    signInOnce(code, async () => {
      const { data } = await api.POST("/api/v1/auth/google/callback", {
        body: { code, state, binding: pending.binding },
      })
      return data!.access_token
    }).then(
      (token) => {
        forgetGoogleSignIn()
        if (!live) return
        tokenStore.setToken(token)
        void navigate(pending.from ?? "/", { replace: true })
      },
      (failure: unknown) => {
        forgetGoogleSignIn()
        if (live) setError(failure)
      }
    )
    return () => {
      live = false
    }
  }, [code, state, pending, navigate])
  if (error !== null) {
    return <Failed purpose="login" message={describeError(error)} />
  }
  return <Waiting label="Signing in with Google…" />
}

function FinishLink({ code, state, pending }: FinishProps) {
  const { token } = useSession()
  const queryClient = useQueryClient()
  const finish = useQuery({
    queryKey: ["google-link-callback", code],
    queryFn: async () => {
      const { data } = await api.POST("/api/v1/auth/google/link/callback", {
        body: { code, state, binding: pending.binding },
      })
      forgetGoogleSignIn()
      queryClient.setQueryData(signInMethodsQueryKey, data!)
      return true
    },
    enabled: token !== null,
    ...once,
  })
  const failed = token === null || finish.isError
  useEffect(() => {
    if (failed) forgetGoogleSignIn()
  }, [failed])
  if (token === null) {
    return (
      <Failed
        purpose="login"
        message="Log in first, then add Google in Settings."
      />
    )
  }
  if (finish.isSuccess) {
    return (
      <Navigate
        to="/settings"
        replace
        state={{ googleLinked: true } satisfies GoogleLinkedState}
      />
    )
  }
  if (finish.isError) {
    return <Failed purpose="link" message={describeError(finish.error)} />
  }
  return <Waiting label="Adding Google…" />
}

function Waiting({ label }: { label: string }) {
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <LoadingState label={label} />
    </main>
  )
}

function Failed({
  purpose,
  message,
}: {
  purpose: PendingGoogleSignIn["purpose"]
  message: string
}) {
  const login = purpose === "login"
  const back = login
    ? { to: "/login", label: "Back to login" }
    : { to: "/settings", label: "Back to Settings" }
  return (
    <AuthCard
      title={login ? "Sign in with Google" : "Add Google"}
      description={
        login
          ? "Google sign-in did not finish."
          : "Google was not added to your account."
      }
      footer={
        <Link
          to={back.to}
          className={cn(buttonVariants({ variant: "outline" }))}
        >
          {back.label}
        </Link>
      }
    >
      <Alert variant="destructive">
        <AlertTitle>
          {login ? "Not signed in" : "Google was not added"}
        </AlertTitle>
        <AlertDescription>{message}</AlertDescription>
      </Alert>
    </AuthCard>
  )
}
