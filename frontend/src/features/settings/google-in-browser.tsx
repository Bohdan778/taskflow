import { useQueryClient, type QueryKey } from "@tanstack/react-query"
import { type Ref, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { openInBrowser } from "@/lib/telegram/mini-app"

/**
 * What stands for a button to Google in the Mini App (#416): Google refuses
 * to sign anyone in inside another app's window, so Settings open in the
 * browser instead, with a session of its own there.
 */
export function GoogleInBrowser({
  label,
  queryKey,
  ref,
}: {
  label: string
  /** Loaded again when the user comes back: it may be connected by then. */
  queryKey: QueryKey
  ref?: Ref<HTMLButtonElement>
}) {
  const queryClient = useQueryClient()
  const [opened, setOpened] = useState(false)

  // On a computer the browser opens next to Telegram, so the page is never
  // hidden and TanStack Query's own refetch, on visibilitychange, stays quiet.
  useEffect(() => {
    if (!opened) return
    const reload = () => void queryClient.invalidateQueries({ queryKey })
    window.addEventListener("focus", reload)
    return () => window.removeEventListener("focus", reload)
  }, [opened, queryClient, queryKey])

  return (
    <div className="flex touch-targets flex-col items-start gap-2">
      <p className="text-sm text-muted-foreground">
        Google does not let you sign in inside Telegram. Open Settings in your
        browser, log in to this TaskFlow account, and do it there.
      </p>
      <Button
        ref={ref}
        variant="outline"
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
