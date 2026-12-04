import { StrictMode } from "react"
import type { Root } from "react-dom/client"

import { PagePlaceholder } from "@/components/page-placeholder"
import { parseApiUrl } from "@/lib/env"

/**
 * Checks the config before loading the app. Modules such as @/lib/api read
 * VITE_API_URL at import time, so the app is imported only after the check:
 * a bad config shows a message instead of a blank page.
 */
export async function bootstrap(root: Root, rawApiUrl: string | undefined) {
  try {
    parseApiUrl(rawApiUrl)
  } catch (error) {
    root.render(
      <PagePlaceholder
        title="Configuration error"
        description={error instanceof Error ? error.message : String(error)}
      />
    )
    return
  }

  const { AppProviders } = await import("@/app/providers")
  root.render(
    <StrictMode>
      <AppProviders />
    </StrictMode>
  )
}
