import { act, screen, waitFor, within } from "@testing-library/react"
import type { ComponentProps } from "react"
import { describe, expect, it, vi } from "vitest"

import { renderApp } from "@/test/render-app"
import { allowSlowBoardRenders, stubTasks, task } from "@/test/tasks"

allowSlowBoardRenders()

// Base UI asks the panel's finalFocus where focus goes from the cleanup of
// its return-focus effect (FloatingFocusManager). That cleanup also runs
// when a dependency of the effect changes while the panel stays open: Base
// UI then cancels its own return (pendingReturnFocusRef). Nothing in the
// panel changes those dependencies today, so the test calls finalFocus the
// way that cleanup would, with the panel still open.
const popup = vi.hoisted(() => ({
  finalFocus: undefined as (() => unknown) | undefined,
}))

vi.mock("@base-ui/react/dialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@base-ui/react/dialog")>()
  function Popup(props: ComponentProps<typeof actual.Dialog.Popup>) {
    if (typeof props.finalFocus === "function") {
      popup.finalFocus = props.finalFocus as () => unknown
    }
    return <actual.Dialog.Popup {...props} />
  }
  return { ...actual, Dialog: { ...actual.Dialog, Popup } }
})

describe("task details panel focus", () => {
  it("leaves focus in the panel when Base UI asks for it while the panel stays open", async () => {
    stubTasks([task({ id: 5, title: "Buy milk" })])
    // No card has this id: nothing on the board to return focus to.
    renderApp("/tasks/abc", { token: "t" })
    const panel = await screen.findByRole("dialog", { name: "Task not found" })
    const close = within(panel).getByRole("button", { name: "Close" })
    await waitFor(() => expect(close).toHaveFocus())
    // Without it the call below does nothing and the test proves nothing.
    expect(popup.finalFocus).toBeTypeOf("function")

    await act(async () => {
      popup.finalFocus!()
      await Promise.resolve()
    })

    expect(panel).toBeInTheDocument()
    expect(close).toHaveFocus()
  })
})
