import { screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { leaveTo } from "@/lib/leave-to"
import { resetMiniAppForTests, startMiniApp } from "@/lib/telegram/mini-app"
import { json, renderApp, stubApi, testUser } from "@/test/render-app"
import {
  addTelegramWebview,
  launchHash,
  removeTelegramWebview,
} from "@/test/telegram"

vi.mock("@/lib/leave-to", () => ({ leaveTo: vi.fn() }))

const CALENDAR = "/api/v1/integrations/google-calendar"

let sent: Array<[string, unknown]>
let calendar: Record<string, unknown>
let methods: Record<string, unknown>

/** Settings of a user in the Mini App; Google may be connected meanwhile. */
function renderSettings() {
  const authorize = vi.fn(() => json(200, { url: "https://accounts.google" }))
  stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    [`GET ${CALENDAR}`]: () => json(200, calendar),
    [`POST ${CALENDAR}/authorize`]: authorize,
    "GET /api/v1/auth/sign-in-methods": () => json(200, methods),
    "POST /api/v1/auth/google/link/authorize": authorize,
  })
  renderApp("/settings", { token: "tok" })
  return authorize
}

const card = (name: string) => screen.findByRole("region", { name })

const opened = () =>
  sent.filter(([type]) => type === "web_app_open_link").map(([, data]) => data)

beforeEach(() => {
  vi.mocked(leaveTo).mockClear()
  sent = addTelegramWebview()
  window.history.replaceState(null, "", `/${launchHash()}`)
  startMiniApp()
  calendar = {
    available: true,
    status: null,
    email: null,
    connected_at: null,
    last_synced_at: null,
    last_error: null,
  }
  methods = {
    password: true,
    google: null,
    google_available: true,
    passkeys: [],
  }
})

afterEach(() => {
  resetMiniAppForTests()
  removeTelegramWebview()
  window.sessionStorage.clear()
  window.history.replaceState(null, "", "/")
})

describe("Google in the Mini App (#416)", () => {
  it.each([
    ["Google Calendar", "Connect in the browser"],
    ["Sign-in methods", "Add Google in the browser"],
  ])("%s opens Settings in the browser", async (region, button) => {
    const user = userEvent.setup()
    const authorize = renderSettings()
    const box = await card(region)

    await user.click(await within(box).findByRole("button", { name: button }))

    expect(opened()).toEqual([{ url: `${window.location.origin}/settings` }])
    expect(authorize).not.toHaveBeenCalled()
    expect(leaveTo).not.toHaveBeenCalled()
    expect(
      within(box).getByText(/Google does not let you sign in inside Telegram/)
    ).toBeInTheDocument()
  })

  it("reconnects a lost calendar in the browser too", async () => {
    calendar = {
      ...calendar,
      status: "reconnect_required",
      email: "ann@gmail.com",
    }
    const user = userEvent.setup()
    renderSettings()
    const box = await card("Google Calendar")

    await user.click(
      await within(box).findByRole("button", {
        name: "Reconnect in the browser",
      })
    )

    expect(opened()).toHaveLength(1)
  })

  it("shows all that was connected once the user is back", async () => {
    const user = userEvent.setup()
    renderSettings()
    const calendarCard = await card("Google Calendar")
    const methodsCard = await card("Sign-in methods")
    await user.click(
      await within(calendarCard).findByRole("button", {
        name: "Connect in the browser",
      })
    )

    // The browser shows all of Settings, so both may have changed there.
    calendar = { ...calendar, status: "connected", email: "ann@gmail.com" }
    methods = { ...methods, google: { email: "ann@gmail.com" } }
    window.dispatchEvent(new Event("focus"))

    expect(
      await within(calendarCard).findByText("Connected as ann@gmail.com")
    ).toBeInTheDocument()
    expect(
      await within(methodsCard).findByText(/Signs in as/)
    ).toBeInTheDocument()
  })

  it("keeps the ordinary buttons outside Telegram", async () => {
    resetMiniAppForTests()
    renderSettings()

    expect(
      await within(await card("Google Calendar")).findByRole("button", {
        name: "Connect Google Calendar",
      })
    ).toBeInTheDocument()
    expect(
      await within(await card("Sign-in methods")).findByRole("button", {
        name: "Add Google",
      })
    ).toBeInTheDocument()
  })
})
