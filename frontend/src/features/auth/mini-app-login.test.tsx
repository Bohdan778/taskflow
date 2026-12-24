import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { tokenStore } from "@/lib/auth/token-store"
import { resetMiniAppForTests, startMiniApp } from "@/lib/telegram/mini-app"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"
import {
  addTelegramWebview,
  initDataFor,
  launchHash,
  removeTelegramWebview,
} from "@/test/telegram"

const SIGN_IN = "POST /api/v1/auth/telegram"
const signedIn = () => json(200, { access_token: "tok", token_type: "bearer" })
const mfaRequired = () =>
  json(200, {
    mfa_required: true,
    mfa_token: "pending-tok",
    expires_in: 300,
    // The server never offers it here; the screen must not either way.
    telegram: true,
  })

let sent: Array<[string, unknown]>

beforeEach(() => {
  tokenStore.forget()
  sent = addTelegramWebview()
  window.history.replaceState(null, "", `/${launchHash()}`)
  startMiniApp()
  sent.length = 0
})

afterEach(() => {
  resetMiniAppForTests()
  removeTelegramWebview()
  localStorage.clear()
  sessionStorage.clear()
})

/** Stubs the sign-in; returns the bodies it was asked with. */
function stub(signIn: Handler, extra: Record<string, Handler> = {}) {
  const asked: unknown[] = []
  stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
    [SIGN_IN]: async (request) => {
      asked.push(await request.clone().json())
      return signIn(request)
    },
    ...extra,
  })
  return asked
}

const heading = (name: string) =>
  screen.findByRole("heading", { level: 1, name })
const button = (name: string) => screen.findByRole("button", { name })

describe("signing in as a Mini App (#204)", () => {
  it("signs in and opens the page that was asked for", async () => {
    const asked = stub(signedIn)

    const { router } = renderApp("/tasks", { strict: true })

    await heading("Tasks")
    expect(router.state.location.pathname).toBe("/tasks")
    expect(tokenStore.getToken()).toBe("tok")
    expect(asked).toEqual([{ init_data: initDataFor() }])
    // The next opening by the same Telegram account keeps the session.
    act(() => startMiniApp())
    expect(tokenStore.getToken()).toBe("tok")
  })

  it("says that it is signing in, and shows no login form", async () => {
    stub(() => new Promise<Response>(() => {}))

    renderApp("/login")

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Signing in with Telegram…"
    )
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument()
  })

  it("asks for the two-step code, not for a tap in Telegram", async () => {
    stub(mfaRequired, { "POST /api/v1/auth/mfa/verify": signedIn })
    const user = userEvent.setup()
    renderApp("/")

    await heading("Two-step login")
    expect(
      screen.queryByRole("button", { name: /Telegram/ })
    ).not.toBeInTheDocument()
    await user.type(screen.getByRole("textbox"), "123456")
    await user.click(await button("Verify"))

    await heading("Dashboard")
    act(() => startMiniApp())
    expect(tokenStore.getToken()).toBe("tok")
  })

  it("going back from the code does not sign in again by itself", async () => {
    const asked = stub(mfaRequired)
    const user = userEvent.setup()
    renderApp("/", { strict: true })

    await user.click(await button("Back to login"))

    expect(await screen.findByText("You are logged out.")).toBeInTheDocument()
    expect(asked).toHaveLength(1)
    await user.click(await button("Log in"))
    await heading("Two-step login")
    expect(asked).toHaveLength(2)
  })

  it("an expired code step says so and waits for the user", async () => {
    const asked = stub(mfaRequired, {
      "POST /api/v1/auth/mfa/verify": () =>
        apiError(400, "mfa_login_expired", "Expired"),
    })
    const user = userEvent.setup()
    renderApp("/")
    await heading("Two-step login")
    await user.type(screen.getByRole("textbox"), "123456")
    await user.click(await button("Verify"))

    expect(
      await screen.findByText("This login has expired. Log in again.")
    ).toBeInTheDocument()
    expect(await button("Log in")).toBeEnabled()
    expect(asked).toHaveLength(1)
  })

  it("explains how to connect Telegram, and tries again", async () => {
    const answers = [
      () => apiError(403, "telegram_not_linked", "Not linked"),
      signedIn,
    ]
    stub(() => answers.shift()!())
    const user = userEvent.setup()
    renderApp("/")

    await heading("Connect Telegram to TaskFlow")
    expect(
      screen.getByText(
        "Open TaskFlow in your browser, go to Settings → Telegram and choose Connect Telegram. Then come back here."
      )
    ).toBeInTheDocument()
    await user.click(await button("Open Settings in the browser"))
    expect(sent).toEqual([
      ["web_app_open_link", { url: `${window.location.origin}/settings` }],
    ])

    await user.click(await button("Try again"))
    await heading("Dashboard")
  })

  it("asks to open the app again when Telegram's data is too old", async () => {
    stub(() => apiError(401, "invalid_init_data", "Invalid"))
    renderApp("/")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This sign-in has expired. Close TaskFlow and open it again from the bot."
    )
    // The same data would be refused again.
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })

  it.each<[string, Handler, string]>([
    [
      "too many attempts",
      () =>
        json(429, {
          error: {
            code: "rate_limited",
            message: "Slow down",
            details: { retry_after: 90 },
          },
        }),
      "Too many attempts. Try again in 2 minutes.",
    ],
    [
      "no bot on the server",
      () => apiError(503, "telegram_unavailable", "No bot"),
      "Something went wrong. Try again.",
    ],
    [
      "no network",
      () => Promise.reject(new TypeError("Failed to fetch")),
      "Could not reach the server. Check your connection.",
    ],
  ])("shows the reason and Try again: %s", async (_, fail, message) => {
    const answers: Handler[] = [fail, signedIn]
    const asked = stub((request) => answers.shift()!(request))
    const user = userEvent.setup()
    renderApp("/")

    expect(await screen.findByRole("alert")).toHaveTextContent(message)
    expect(asked).toHaveLength(1)
    await user.click(await button("Try again"))

    await heading("Dashboard")
  })

  it("stays logged out after Log out", async () => {
    const asked = stub(signedIn)
    const user = userEvent.setup()
    renderApp("/", { token: "saved" })
    await heading("Dashboard")

    act(() => tokenStore.clearToken("logout"))

    expect(await screen.findByText("You are logged out.")).toBeInTheDocument()
    expect(asked).toHaveLength(0)
    await user.click(await button("Log in"))
    await heading("Dashboard")
    expect(asked).toHaveLength(1)
  })

  it("signs in again once after the session expired", async () => {
    const asked = stub(signedIn)
    const { router } = renderApp("/tasks", { token: "saved", strict: true })
    await heading("Tasks")

    act(() => tokenStore.clearToken("expired"))

    await waitFor(() => expect(tokenStore.getToken()).toBe("tok"))
    await heading("Tasks")
    expect(router.state.location.pathname).toBe("/tasks")
    expect(asked).toHaveLength(1)

    act(() => tokenStore.clearToken("expired"))

    expect(
      await screen.findByText("Your session has expired. Log in again.")
    ).toBeInTheDocument()
    expect(await button("Log in")).toBeEnabled()
    expect(asked).toHaveLength(1)
  })

  it("shows the ordinary login form outside Telegram", async () => {
    resetMiniAppForTests()
    const asked = stub(signedIn)

    renderApp("/login")

    expect(await screen.findByLabelText("Password")).toBeInTheDocument()
    expect(asked).toHaveLength(0)
  })
})
