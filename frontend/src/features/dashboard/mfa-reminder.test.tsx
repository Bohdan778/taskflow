import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { kyivSettings } from "@/test/calendar"
import {
  allowSlowDashboardRenders,
  mfaOn,
  renderDashboard,
  stubDashboard,
} from "@/test/dashboard"
import { apiError, json } from "@/test/render-app"

allowSlowDashboardRenders()

const off = {
  available: true,
  enabled: false,
  enabled_at: null,
  backup_codes_left: 0,
  reminder: true,
}

const NAME = "Protect your account with two-step login"

/** Until GET /auth/mfa has answered and the answer is on the page, its
 * absence proves nothing. */
async function afterStatus(requests: Request[]) {
  await waitFor(() =>
    expect(
      requests.some((r) => new URL(r.url).pathname === "/api/v1/auth/mfa")
    ).toBe(true)
  )
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

describe("Dashboard: reminder to turn on two-step login (#404)", () => {
  it("shows a user without it why and where to turn it on", async () => {
    stubDashboard(undefined, {
      "GET /api/v1/auth/mfa": () => json(200, off),
    })
    renderDashboard()

    const reminder = await screen.findByRole("region", { name: NAME })
    expect(reminder).toHaveTextContent(/leaked password alone/)
    expect(reminder).toHaveTextContent(/optional/)
    expect(
      within(reminder).getByRole("link", { name: "Turn on in Settings" })
    ).toHaveAttribute("href", "/settings#two-factor")
  })

  it("is not there for a user with it on", async () => {
    const { requests } = stubDashboard(undefined, {
      "GET /api/v1/auth/mfa": () => json(200, mfaOn),
    })
    renderDashboard()

    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument()
    await afterStatus(requests)
    expect(screen.queryByRole("region", { name: NAME })).toBeNull()
  })

  it("is not there when the status cannot be loaded", async () => {
    const { requests } = stubDashboard(undefined, {
      "GET /api/v1/auth/mfa": () => apiError(400, "bad", "Bad"),
    })
    renderDashboard()

    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument()
    await afterStatus(requests)
    expect(screen.queryByRole("region", { name: NAME })).toBeNull()
  })

  it("closes with Not now, on the server", async () => {
    let status = off
    const { requests } = stubDashboard(undefined, {
      "GET /api/v1/auth/mfa": () => json(200, status),
      "POST /api/v1/auth/mfa/reminder/dismiss": () => {
        status = { ...off, reminder: false }
        return new Response(null, { status: 204 })
      },
    })
    renderDashboard()
    const user = userEvent.setup()

    const reminder = await screen.findByRole("region", { name: NAME })
    await user.click(within(reminder).getByRole("button", { name: "Not now" }))

    await waitFor(() =>
      expect(screen.queryByRole("region", { name: NAME })).toBeNull()
    )
    // Not lost on <body> with the button gone: back on the page.
    expect(document.getElementById("main-content")).toHaveFocus()
    expect(
      requests.filter(
        (r) =>
          r.method === "POST" &&
          new URL(r.url).pathname === "/api/v1/auth/mfa/reminder/dismiss"
      )
    ).toHaveLength(1)
  })

  it("stays and says so when closing fails", async () => {
    stubDashboard(undefined, {
      "GET /api/v1/auth/mfa": () => json(200, off),
      "POST /api/v1/auth/mfa/reminder/dismiss": () =>
        apiError(400, "bad", "Bad"),
    })
    renderDashboard()
    const user = userEvent.setup()

    const reminder = await screen.findByRole("region", { name: NAME })
    await user.click(within(reminder).getByRole("button", { name: "Not now" }))

    expect(
      await within(reminder).findByText(/Could not close the reminder/)
    ).toBeInTheDocument()
    expect(screen.getByRole("region", { name: NAME })).toBeInTheDocument()
  })

  it("leads to the Turn on button in Settings", async () => {
    stubDashboard(undefined, {
      "GET /api/v1/auth/mfa": () => json(200, off),
      "GET /api/v1/users/me/settings": () => json(200, kyivSettings),
      "GET /api/v1/auth/sign-in-methods": () =>
        json(200, { password: true, google: null, passkeys: [] }),
    })
    renderDashboard()
    const user = userEvent.setup()

    const reminder = await screen.findByRole("region", { name: NAME })
    await user.click(
      within(reminder).getByRole("link", { name: "Turn on in Settings" })
    )

    const card = await screen.findByRole("region", { name: /Two-step login/ })
    const turnOn = await within(card).findByRole("button", { name: "Turn on" })
    await waitFor(() => expect(turnOn).toHaveFocus())
  })
})
