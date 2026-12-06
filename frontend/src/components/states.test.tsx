import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { InboxIcon } from "lucide-react"
import { describe, expect, it, vi } from "vitest"

import { EmptyState, ErrorState, LoadingState } from "@/components/states"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ApiError } from "@/lib/api/errors"

describe("LoadingState", () => {
  it("announces loading with a visible label", () => {
    render(<LoadingState label="Loading tasks…" />)

    const status = screen.getByRole("status")
    expect(status).toHaveTextContent("Loading tasks…")
    // aria-busy on a live region holds its announcement back until it is
    // cleared; this region is removed still busy, so it would never be read.
    expect(status).not.toHaveAttribute("aria-busy")
    // One status region, not a second one from the spinner inside it.
    expect(screen.getAllByRole("status")).toHaveLength(1)
  })

  it("defaults the label to Loading…", () => {
    render(<LoadingState />)
    expect(screen.getByRole("status")).toHaveTextContent("Loading…")
  })

  it("shows a page's own skeleton and keeps the label for screen readers", () => {
    render(
      <LoadingState label="Loading projects…">
        <Skeleton data-testid="row" className="h-8" />
      </LoadingState>
    )

    const status = screen.getByRole("status")
    expect(status).toContainElement(screen.getByTestId("row"))
    expect(screen.getByText("Loading projects…")).toHaveClass("sr-only")
  })
})

describe("EmptyState", () => {
  it("explains what is missing and offers the next step", () => {
    render(
      <EmptyState
        icon={InboxIcon}
        title="No tasks yet"
        description="Create a task to start planning."
      >
        <Button>New task</Button>
      </EmptyState>
    )

    expect(
      screen.getByRole("heading", { level: 2, name: "No tasks yet" })
    ).toBeInTheDocument()
    expect(
      screen.getByText("Create a task to start planning.")
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "New task" })).toBeInTheDocument()
  })

  it("can be the page's main heading", () => {
    render(<EmptyState title="Page not found" level={1} />)
    expect(
      screen.getByRole("heading", { level: 1, name: "Page not found" })
    ).toBeInTheDocument()
  })
})

describe("ErrorState", () => {
  it("alerts with a title and the error's message", () => {
    render(
      <ErrorState
        title="Could not load tasks"
        error={new ApiError(503, "unavailable", "Service unavailable", null)}
      />
    )

    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent("Could not load tasks")
    expect(alert).toHaveTextContent("Service unavailable")
  })

  it("defaults the title and hides a programming error's message", () => {
    render(<ErrorState error={new TypeError("x is undefined")} />)

    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent("Something went wrong")
    expect(alert).toHaveTextContent("Something went wrong. Try again.")
    expect(alert).not.toHaveTextContent("x is undefined")
  })

  it("prefers an explicit description over the error", () => {
    render(
      <ErrorState
        description="This page failed to load."
        error={new ApiError(500, "internal", "Internal error", null)}
      />
    )
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This page failed to load."
    )
    expect(screen.getByRole("alert")).not.toHaveTextContent("Internal error")
  })

  it("retries on Try again", async () => {
    const onRetry = vi.fn()
    render(<ErrorState onRetry={onRetry} />)

    await userEvent.click(screen.getByRole("button", { name: "Try again" }))

    expect(onRetry).toHaveBeenCalledOnce()
  })

  it("keeps Try again focused but inactive while the retry runs", async () => {
    const onRetry = vi.fn()
    render(<ErrorState onRetry={onRetry} retrying />)
    const button = screen.getByRole("button", { name: /Try again/ })

    // A disabled button drops keyboard focus to <body>; this one keeps it.
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute("aria-disabled", "true")
    button.focus()
    expect(button).toHaveFocus()

    await userEvent.click(button)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it("has no Try again without a retry handler", () => {
    render(<ErrorState />)
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("can be the page's main heading", () => {
    render(<ErrorState title="Could not load your account" level={1} />)
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Could not load your account",
      })
    ).toBeInTheDocument()
  })

  it("shows extra actions next to Try again", () => {
    render(
      <ErrorState onRetry={() => {}}>
        <Button variant="outline">Log out</Button>
      </ErrorState>
    )
    expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument()
  })
})
