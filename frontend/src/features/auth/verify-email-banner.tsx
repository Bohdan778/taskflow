import { useMutation } from "@tanstack/react-query"
import { MailIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useMailEnabled } from "@/features/auth/mail"
import { useCurrentUser } from "@/features/auth/session"
import { formErrorFrom } from "@/features/auth/validation"
import { api } from "@/lib/api"

/**
 * Over every page while the address is not confirmed (#208), when the
 * server sends emails at all: a forgotten password cannot be reset until
 * then. Send again mails a new link, which replaces the older one.
 */
export function VerifyEmailBanner() {
  const { data: user } = useCurrentUser()
  const unconfirmed = user?.email_verified_at === null
  const mailEnabled = useMailEnabled({ enabled: unconfirmed })
  const resend = useMutation({
    mutationFn: async () => {
      await api.POST("/api/v1/auth/verify-email/resend")
    },
  })

  if (!unconfirmed || !mailEnabled) return null

  return (
    <section
      aria-label="Confirm your email"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted/50 px-4 py-2 text-sm"
    >
      <MailIcon aria-hidden="true" className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        Confirm your email: open the link we sent to{" "}
        <span className="font-medium break-all">{user.email}</span>. Until then
        a forgotten password cannot be reset.
      </p>
      <p role="status" className="text-muted-foreground">
        {resend.isSuccess
          ? "Sent. The newest link replaces the older ones."
          : resend.isError
            ? formErrorFrom(resend.error)
            : null}
      </p>
      <Button
        variant="outline"
        size="sm"
        disabled={resend.isPending}
        onClick={() => resend.mutate()}
      >
        {resend.isPending && (
          <Spinner data-icon="inline-start" aria-hidden="true" />
        )}
        Send again
      </Button>
    </section>
  )
}
