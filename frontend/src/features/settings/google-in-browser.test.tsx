import { screen, waitFor, within } from "@testing-library/react"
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
const GOOGLE = "/api/v1/auth/google/link"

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
    [`POST ${GOOGLE}/authorize`]: authorize,
    [`DELETE ${CALENDAR}`]: () => new Response(null, { status: 204 }),
    [`DELETE ${GOOGLE}`]: () => new Response(null, { status: 204 }),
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
    ["Google Calendar", "Connect Google Calendar in the browser"],
    ["Sign-in methods", "Add Google in the browser"],
  ])("%s opens Settings in the browser", async (region, button) => {
    const user = userEvent.setup()
    const authorize = renderSettings()
    const box = await card(region)

    const inBrowser = await within(box).findByRole("button", { name: button })
    expect(inBrowser).toHaveAccessibleDescription(
      /Google does not let you sign in inside Telegram/
    )
    await user.click(inBrowser)

    expect(opened()).toEqual([{ url: `${window.location.origin}/settings` }])
    expect(authorize).not.toHaveBeenCalled()
    expect(leaveTo).not.toHaveBeenCalled()
    // The browser may be logged in to another account.
    expect(
      within(box).getByText(/you are logged in as ann@example\.com/)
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

  it.each([
    ["Google Calendar", "Connect Google Calendar in the browser"],
    ["Sign-in methods", "Add Google in the browser"],
  ])("%s: all that was connected shows on return", async (region, button) => {
    const user = userEvent.setup()
    renderSettings()
    const calendarCard = await card("Google Calendar")
    const methodsCard = await card("Sign-in methods")
    const inBrowser = await within(await card(region)).findByRole("button", {
      name: button,
    })
    await user.click(inBrowser)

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
    // The button went with the focus it had, which must not fall to <body>.
    expect(inBrowser).not.toBeInTheDocument()
    expect(document.getElementById("main-content")).toHaveFocus()
  })

  it.each([
    ["Google Calendar", "Connect Google Calendar in the browser"],
    ["Sign-in methods", "Add Google in the browser"],
  ])("%s: focus is on the button after Disconnect", async (region, button) => {
    calendar = { ...calendar, status: "connected", email: "ann@gmail.com" }
    methods = { ...methods, google: { email: "ann@gmail.com" } }
    const user = userEvent.setup()
    renderSettings()
    const box = await card(region)
    await user.click(
      await within(box).findByRole("button", { name: "Disconnect" })
    )
    const question = await screen.findByRole("alertdialog")

    calendar = { ...calendar, status: null, email: null }
    methods = { ...methods, google: null }
    await user.click(
      within(question).getByRole("button", { name: "Disconnect" })
    )

    const inBrowser = await within(box).findByRole("button", { name: button })
    await waitFor(() => expect(inBrowser).toHaveFocus())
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
