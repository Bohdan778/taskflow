import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { QueryState } from "@/components/query-state"
import { EmptyState } from "@/components/states"
import { ApiError } from "@/lib/api/errors"

type Fetcher = () => Promise<string[]>

function Items({ fetcher }: { fetcher: Fetcher }) {
  const query = useQuery({ queryKey: ["items"], queryFn: fetcher })
  return (
    <QueryState
      query={query}
      errorTitle="Could not load items"
      isEmpty={(items) => items.length === 0}
      empty={<EmptyState title="No items yet" />}
    >
      {(items) => (
        <ul>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </QueryState>
  )
}

function renderItems(fetcher: Fetcher) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <Items fetcher={fetcher} />
    </QueryClientProvider>
  )
  return queryClient
}

const down = () =>
  Promise.reject(new ApiError(503, "unavailable", "Service unavailable", null))

describe("QueryState", () => {
  it("shows the loading state, then the data", async () => {
    let resolve: (items: string[]) => void = () => {}
    renderItems(() => new Promise((r) => (resolve = r)))

    expect(screen.getByRole("status")).toHaveTextContent("Loading…")

    act(() => resolve(["Write the plan"]))

    expect(await screen.findByText("Write the plan")).toBeInTheDocument()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("shows the error and loads the data on Try again", async () => {
    let up = false
    renderItems(() => (up ? Promise.resolve(["Ship it"]) : down()))

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("Could not load items")
    expect(alert).toHaveTextContent("Service unavailable")

    up = true
    await userEvent.click(screen.getByRole("button", { name: "Try again" }))

    expect(await screen.findByText("Ship it")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("shows the empty state when there is nothing to show", async () => {
    renderItems(() => Promise.resolve([]))

    expect(
      await screen.findByRole("heading", { name: "No items yet" })
    ).toBeInTheDocument()
    expect(screen.queryByRole("list")).toBeNull()
  })

  it("keeps the data on screen when a background refetch fails", async () => {
    let up = true
    const queryClient = renderItems(() =>
      up ? Promise.resolve(["Ship it"]) : down()
    )
    await screen.findByText("Ship it")

    up = false
    await act(async () => {
      await queryClient.refetchQueries()
      // TanStack Query notifies observers on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(queryClient.getQueryState(["items"])?.status).toBe("error")

    expect(screen.getByText("Ship it")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).toBeNull()
  })
})
