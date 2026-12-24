import { useQueryClient } from "@tanstack/react-query"
import { type Ref, useEffect, useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { useCurrentUser } from "@/features/auth/session"
import { googleCalendarQueryKey } from "@/features/settings/google-calendar-api"
import { signInMethodsQueryKey } from "@/features/settings/sign-in-methods-api"
import { openInBrowser } from "@/lib/telegram/mini-app"

/**
 * What stands for a button to Google in the Mini App (#416): Google refuses
 * to sign anyone in inside another app's window, so Settings open in the
 * browser instead, with a session of its own there.
 */
export function GoogleInBrowser({
  label,
  ref,
}: {
  label: string
  ref?: Ref<HTMLButtonElement>
}) {
  const queryClient = useQueryClient()
  // The browser may be logged in to another account, so the text names this one.
  const email = useCurrentUser().data?.email ?? "the same user"
  const noteId = useId()
  const [opened, setOpened] = useState(false)

  // The browser shows all of Settings, so the calendar and the sign-in may
  // both be connected by the time the user is back.
  // On a computer the browser opens next to Telegram, so the page is never
  // hidden and TanStack Query's own refetch, on visibilitychange, stays quiet.
  useEffect(() => {
    if (!opened) return
    const reload = () => {
      void queryClient.invalidateQueries({ queryKey: googleCalendarQueryKey })
      void queryClient.invalidateQueries({ queryKey: signInMethodsQueryKey })
    }
    window.addEventListener("focus", reload)
    return () => {
      window.removeEventListener("focus", reload)
      // Once connected, the button goes, and its focus would fall to <body>:
      // the page takes it, as in QueryState.
      if (document.activeElement === document.body) {
        document.getElementById("main-content")?.focus()
      }
    }
  }, [opened, queryClient])

  return (
    <div className="flex touch-targets flex-col items-start gap-2">
      <p id={noteId} className="text-sm break-words text-muted-foreground">
        Google does not let you sign in inside Telegram. Open Settings in your
        browser, check that you are logged in as {email}, and do it there.
      </p>
      <Button
        ref={ref}
        variant="outline"
        // The longest label does not fit in one line at 320 px.
        className="h-auto min-h-8 max-w-full whitespace-normal"
        aria-describedby={noteId}
        onClick={() => {
          setOpened(true)
          openInBrowser(`${window.location.origin}/settings`)
        }}
      >
        {label}
      </Button>
    </div>
  )
}
