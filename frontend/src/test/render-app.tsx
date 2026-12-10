import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render } from "@testing-library/react"
import { Fragment, StrictMode } from "react"
import { createMemoryRouter, RouterProvider } from "react-router"
import { vi } from "vitest"

import { routes } from "@/app/routes"
import { ThemeProvider } from "@/components/theme-provider"
import { SessionCacheReset } from "@/features/auth/session"
import { tokenStore } from "@/lib/auth/token-store"

export type Handler = (request: Request) => Response | Promise<Response>

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

export function apiError(status: number, code: string, message: string) {
  return json(status, { error: { code, message, details: null } })
}

export const testUser = {
  id: 1,
  email: "ann@example.com",
  created_at: "2026-12-01T10:00:00Z",
}

/**
 * Stubs global fetch with handlers keyed by "METHOD /path". A request with
 * no handler gets a 501, so a test never reaches the network.
 */
export function stubApi(handlers: Record<string, Handler>) {
  const fetchMock = vi.fn(async (request: Request) => {
    const { pathname } = new URL(request.url)
    const handler = handlers[`${request.method} ${pathname}`]
    if (!handler) {
      return apiError(501, "no_handler", `${request.method} ${pathname}`)
    }
    return handler(request)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

/**
 * Renders the app's routes at a path (or a location with state), optionally
 * logged in. A location with a key stands for a restored history entry, as
 * after a reload; without one the router gives the first entry "default".
 * `strict` mounts everything twice, as the app itself does in development.
 */
export function renderApp(
  entry: string | { pathname: string; state?: unknown; key?: string },
  options: { token?: string; strict?: boolean } = {}
) {
  if (options.token) tokenStore.setToken(options.token)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createMemoryRouter(routes, { initialEntries: [entry] })
  // The same providers as AppProviders, with a fresh query client and router.
  const Mode = options.strict ? StrictMode : Fragment
  render(
    <Mode>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <SessionCacheReset />
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ThemeProvider>
    </Mode>
  )
  return { router, queryClient }
}
