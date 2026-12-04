import { QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "react-router"

import { router } from "@/app/router"
import { ThemeProvider } from "@/components/theme-provider"
import { SessionCacheReset } from "@/features/auth/session"
import { queryClient } from "@/lib/query-client"

export function AppProviders() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <SessionCacheReset />
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>
  )
}
