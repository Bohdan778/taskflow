import { screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { json, renderApp, stubApi, testUser } from "@/test/render-app"

// A page with a bug: it throws while rendering.
vi.mock("@/features/settings/settings-page", () => ({
  SettingsPage: () => {
    throw new Error("boom")
  },
}))

describe("a page that throws inside the layout", () => {
  it("shows the error in place and keeps the navigation", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    stubApi({ "GET /api/v1/users/me": () => json(200, testUser) })
    const { router } = renderApp("/settings", { token: "t" })

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Something went wrong",
      })
    ).toBeInTheDocument()
    expect(screen.queryByText("boom")).toBeNull()
    const nav = screen.getByRole("navigation", { name: "Main" })

    // The way out still works: another section renders normally.
    await userEvent.click(within(nav).getByRole("link", { name: "Tasks" }))

    expect(
      await screen.findByRole("heading", { level: 1, name: "Tasks" })
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/tasks")
  })
})
