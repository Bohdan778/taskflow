import {
  type DefaultOptions,
  keepPreviousData,
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"

import { QueryState } from "@/components/query-state"
import { EmptyState } from "@/components/states"
import { ApiError } from "@/lib/api/errors"
import { shouldRetry } from "@/lib/query-client"

type Fetcher = () => Promise<string[]>

function Items({
  fetcher,
  enabled,
  errorLevel,
}: {
  fetcher: Fetcher
  enabled?: boolean
  errorLevel?: 1 | 2
}) {
  const query = useQuery({ queryKey: ["items"], queryFn: fetcher, enabled })
  return (
    <QueryState
      query={query}
      errorTitle="Could not load items"
      errorLevel={errorLevel}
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

function renderItems(
  fetcher: Fetcher,
  enabled?: boolean,
  errorLevel?: 1 | 2,
  // No retries by default: most tests watch one request at a time.
  queries: DefaultOptions["queries"] = { retry: false }
) {
  const queryClient = new QueryClient({ defaultOptions: { queries } })
  // As in ProtectedLayout: the navigation, then the page in #main-content.
  render(
    <QueryClientProvider client={queryClient}>
      <nav>
        <a href="/tasks">Tasks</a>
      </nav>
      <div id="main-content" tabIndex={-1}>
        <Items fetcher={fetcher} enabled={enabled} errorLevel={errorLevel} />
      </div>
    </QueryClientProvider>
  )
  return queryClient
}

/** A fetcher that fails until up(), then returns the items. */
function failingUntilUp(items: string[]) {
  let isUp = false
  let resolve: (items: string[]) => void = () => {}
  return {
    fetcher: () =>
      isUp ? new Promise<string[]>((r) => (resolve = r)) : down(),
    up: () => (isUp = true),
    /** Lets the pending retry succeed. */
    arrive: () => act(() => resolve(items)),
  }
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

  it("moves focus to the page when a successful Try again removes the button", async () => {
    // Without this the focused button unmounts and focus falls to <body>:
    // the next Tab starts from the top of the document (#110).
    const server = failingUntilUp(["Ship it"])
    renderItems(server.fetcher)
    const retry = await screen.findByRole("button", { name: "Try again" })

    server.up()
    retry.focus()
    await userEvent.keyboard("{Enter}")
    // Focus stays on the button while the retry runs.
    expect(retry).toHaveFocus()

    await server.arrive()

    expect(await screen.findByText("Ship it")).toBeInTheDocument()
    expect(document.getElementById("main-content")).toHaveFocus()
  })

  it("keeps the error and the focused button while a retry runs and fails", async () => {
    // TanStack Query clears the error when a retry starts; showing the
    // loading state then would drop the button and its focus (#110).
    let reject: (error: unknown) => void = () => {}
    let first = true
    renderItems(() => {
      if (first) {
        first = false
        return down()
      }
      return new Promise((_, r) => (reject = r))
    })
    const retry = await screen.findByRole("button", { name: "Try again" })

    retry.focus()
    await userEvent.keyboard("{Enter}")

    expect(screen.getByRole("alert")).toHaveTextContent("Service unavailable")
    expect(retry).toHaveAttribute("aria-disabled", "true")
    expect(retry).toHaveFocus()

    await act(async () => {
      reject(new ApiError(503, "unavailable", "Still unavailable", null))
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(screen.getByRole("alert")).toHaveTextContent("Still unavailable")
    expect(retry).toHaveAttribute("aria-disabled", "false")
    expect(retry).toHaveFocus()
  })

  it("announces the retry and a failure with the same message", async () => {
    // The alert stays through the retry, so an unchanged message would not
    // be read again: a separate status says how the retry went.
    let reject: (error: unknown) => void = () => {}
    let first = true
    renderItems(() => {
      if (first) {
        first = false
        return down()
      }
      return new Promise((_, r) => (reject = r))
    })
    const retry = await screen.findByRole("button", { name: "Try again" })
    const status = screen.getByRole("status")
    expect(status).toBeEmptyDOMElement()

    await userEvent.click(retry)
    expect(status).toHaveTextContent("Retrying…")

    await act(async () => {
      reject(new ApiError(503, "unavailable", "Service unavailable", null))
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(status).toHaveTextContent("Try again failed: Service unavailable")
  })

  it("keeps the error and the focused button while a retry waits for the network", async () => {
    // Offline, TanStack Query pauses the retry (fetchStatus "paused", not
    // "fetching"): the loading state in its place would drop the button.
    renderItems(down)
    const retry = await screen.findByRole("button", { name: "Try again" })

    onlineManager.setOnline(false)
    try {
      retry.focus()
      await userEvent.keyboard("{Enter}")

      expect(screen.getByRole("alert")).toHaveTextContent("Service unavailable")
      expect(screen.queryByText("Loading…")).toBeNull()
      expect(retry).toHaveAttribute("aria-disabled", "true")
      expect(retry).toHaveFocus()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it("does not show the error of another query while a failed one reloads", async () => {
    // The calendar keeps one QueryState for its events while the week, and
    // so the query key, changes: week A fails, week B fails, back to A.
    function Week({ week, fetcher }: { week: string; fetcher: Fetcher }) {
      const query = useQuery({ queryKey: ["week", week], queryFn: fetcher })
      return (
        <QueryState query={query} errorTitle="Could not load events">
          {(items) => <p>{items.join(", ")}</p>}
        </QueryState>
      )
    }
    const failure = (message: string) => () =>
      Promise.reject(new ApiError(500, "error", message, null))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <Week week="A" fetcher={failure("Week A failed")} />
      </QueryClientProvider>
    )
    expect(await screen.findByRole("alert")).toHaveTextContent("Week A failed")

    rerender(
      <QueryClientProvider client={queryClient}>
        <Week week="B" fetcher={failure("Week B failed")} />
      </QueryClientProvider>
    )
    expect(await screen.findByRole("alert")).toHaveTextContent("Week B failed")

    rerender(
      <QueryClientProvider client={queryClient}>
        <Week week="A" fetcher={() => new Promise(() => {})} />
      </QueryClientProvider>
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))

    expect(screen.queryByText(/Week B failed/)).toBeNull()
  })

  it("keeps the error, not the last key's placeholder data, while a retry runs", async () => {
    // Analytics keeps the last period's figures as placeholder data while
    // the next one loads (keepPreviousData). Once the next one has failed,
    // its retry must not bring the last period's figures back in its place.
    function Period({ name, fetcher }: { name: string; fetcher: Fetcher }) {
      const query = useQuery({
        queryKey: ["period", name],
        queryFn: fetcher,
        placeholderData: keepPreviousData,
      })
      return (
        <QueryState query={query} errorTitle="Could not load the period">
          {(items) => <p>{items.join(", ")}</p>}
        </QueryState>
      )
    }
    const user = userEvent.setup()
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const wrap = (node: ReactNode) => (
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    )
    const { rerender } = render(
      wrap(<Period name="A" fetcher={async () => ["Period A figures"]} />)
    )
    await screen.findByText("Period A figures")

    const b = failingUntilUp(["Period B figures"])
    rerender(wrap(<Period name="B" fetcher={b.fetcher} />))
    const retry = await screen.findByRole("button", { name: "Try again" })
    b.up()
    await user.click(retry)

    expect(screen.queryByText("Period A figures")).toBeNull()
    expect(
      screen.getByRole("heading", { name: "Could not load the period" })
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Try again/ })).toHaveFocus()

    await b.arrive()
    expect(await screen.findByText("Period B figures")).toBeInTheDocument()
  })

  it("moves focus to the page when a refetch without Try again removes the focused button", async () => {
    // e.g. the query refetches as the user comes back to the tab
    let up = false
    const queryClient = renderItems(() =>
      up ? Promise.resolve(["Ship it"]) : down()
    )
    const retry = await screen.findByRole("button", { name: "Try again" })
    retry.focus()

    up = true
    await act(() => queryClient.refetchQueries())

    expect(await screen.findByText("Ship it")).toBeInTheDocument()
    expect(document.getElementById("main-content")).toHaveFocus()
  })

  it("keeps focus on Try again through the app's own retries of a 5xx", async () => {
    // The app retries a 5xx up to 3 times before the error shows, and a press
    // on Try again runs all of those again: the button waits through them.
    let calls = 0
    const slowlyDown = () => {
      calls += 1
      return new Promise<string[]>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new ApiError(503, "unavailable", "Service unavailable", null)
            ),
          5
        )
      )
    }
    renderItems(slowlyDown, undefined, undefined, {
      retry: shouldRetry,
      retryDelay: 0,
    })
    const retry = await screen.findByRole(
      "button",
      { name: "Try again" },
      { timeout: 2000 }
    )
    expect(calls).toBe(4)

    retry.focus()
    await userEvent.keyboard("{Enter}")
    expect(retry).toHaveAttribute("aria-disabled", "true")

    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "false"))
    expect(calls).toBe(8)
    expect(screen.getByRole("alert")).toHaveTextContent("Service unavailable")
    expect(retry).toHaveFocus()
  })

  it("leaves focus alone when the user moved on before the retry succeeded", async () => {
    const server = failingUntilUp(["Ship it"])
    renderItems(server.fetcher)
    const retry = await screen.findByRole("button", { name: "Try again" })

    server.up()
    await userEvent.click(retry)
    const elsewhere = screen.getByRole("link", { name: "Tasks" })
    elsewhere.focus()

    await server.arrive()

    expect(await screen.findByText("Ship it")).toBeInTheDocument()
    expect(elsewhere).toHaveFocus()
  })

  it("does not take focus when the data loads without a retry", async () => {
    let resolve: (items: string[]) => void = () => {}
    renderItems(() => new Promise((r) => (resolve = r)))

    await act(() => resolve(["Ship it"]))

    expect(await screen.findByText("Ship it")).toBeInTheDocument()
    expect(document.body).toHaveFocus()
  })

  it("titles the error as a section by default", async () => {
    renderItems(down)
    expect(
      await screen.findByRole("heading", {
        level: 2,
        name: "Could not load items",
      })
    ).toBeInTheDocument()
  })

  it("titles the error as the page when it fills the page", async () => {
    renderItems(down, undefined, 1)
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Could not load items",
      })
    ).toBeInTheDocument()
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

  it("shows nothing, not an endless loading state, for a disabled query", async () => {
    // e.g. the details of a selection while nothing is selected
    const fetcher = vi.fn(() => Promise.resolve(["Ship it"]))
    renderItems(fetcher, false)

    // Give a would-be fetch the chance to start.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))

    expect(screen.queryByRole("status")).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.queryByRole("list")).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
