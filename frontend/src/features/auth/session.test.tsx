import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render } from "@testing-library/react"
import { beforeEach, describe, expect, it } from "vitest"

import { SessionCacheReset } from "@/features/auth/session"
import { tokenStore } from "@/lib/auth/token-store"

const KEY = ["users", "me"]

function renderWithCache() {
  const queryClient = new QueryClient()
  queryClient.setQueryData(KEY, { id: 1 })
  render(
    <QueryClientProvider client={queryClient}>
      <SessionCacheReset />
    </QueryClientProvider>
  )
  return queryClient
}

describe("SessionCacheReset", () => {
  beforeEach(() => tokenStore.setToken("tok"))

  it("keeps the cache when the same session gets a renewed token", () => {
    const queryClient = renderWithCache()

    act(() => tokenStore.renewToken("renewed-tok"))

    expect(queryClient.getQueryData(KEY)).toEqual({ id: 1 })
  })

  it("drops the cache on a new login", () => {
    const queryClient = renderWithCache()

    act(() => tokenStore.setToken("other-tok"))

    expect(queryClient.getQueryData(KEY)).toBeUndefined()
  })

  it("drops the cache on a logout after a renewal", () => {
    const queryClient = renderWithCache()

    act(() => tokenStore.renewToken("renewed-tok"))
    act(() => tokenStore.clearToken("logout"))

    expect(queryClient.getQueryData(KEY)).toBeUndefined()
  })
})
