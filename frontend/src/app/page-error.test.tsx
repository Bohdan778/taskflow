import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { json, renderApp, stubApi, testUser } from "@/test/render-app"

// Pages with a bug: they throw while rendering. Settings is inside the
// layout, Register outside it.
vi.mock("@/features/settings/settings-page", () => ({
  SettingsPage: () => {
    throw new Error("boom")
  },
}))
vi.mock("@/features/auth/register-page", () => ({
  RegisterPage: () => {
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
    // Still the section the user is in, with its navigation.
    expect(document.title).toBe("Settings · TaskFlow")
    const nav = screen.getByRole("navigation", { name: "Main" })

    // The way out still works: another section renders normally.
    await userEvent.click(within(nav).getByRole("link", { name: "Tasks" }))

    expect(
      await screen.findByRole("heading", { level: 1, name: "Tasks" })
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/tasks")
  })
})

describe("a page that throws outside the layout", () => {
  it("names the tab after the error, not the page before", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { router } = renderApp("/login")
    await waitFor(() => expect(document.title).toBe("Login · TaskFlow"))

    await act(() => router.navigate("/register"))

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Something went wrong",
      })
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(document.title).toBe("Something went wrong · TaskFlow")
    )
  })
})
