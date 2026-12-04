import { StrictMode } from "react"
import type { Root } from "react-dom/client"

import { PagePlaceholder } from "@/components/page-placeholder"
import { parseApiUrl } from "@/lib/env"

type LoadApp = () => Promise<typeof import("@/app/providers")>

const loadAppModule: LoadApp = () => import("@/app/providers")

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Checks the config before loading the app. Modules such as @/lib/api read
 * VITE_API_URL at import time, so the app is imported only after the check:
 * a bad config shows a message instead of a blank page. So does an app chunk
 * that fails to load, e.g. a stale tab after a redeploy.
 */
export async function bootstrap(
  root: Root,
  rawApiUrl: string | undefined,
  loadApp: LoadApp = loadAppModule
) {
  try {
    parseApiUrl(rawApiUrl)
  } catch (error) {
    root.render(
      <PagePlaceholder
        title="Configuration error"
        description={errorMessage(error)}
      />
    )
    return
  }

  let AppProviders: Awaited<ReturnType<LoadApp>>["AppProviders"]
  try {
    ;({ AppProviders } = await loadApp())
  } catch (error) {
    console.error(error)
    root.render(
      <PagePlaceholder
        title="The app failed to load"
        description={`Reload the page. If it keeps failing, the app may have just been updated, or the network is down. (${errorMessage(error)})`}
      />
    )
    return
  }

  root.render(
    <StrictMode>
      <AppProviders />
    </StrictMode>
  )
}
