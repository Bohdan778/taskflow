import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { GOOGLE_SIGN_IN_KEY } from "@/features/auth/google-sign-in"
import type { SignInMethods } from "@/features/settings/sign-in-methods-api"
import { tokenStore } from "@/lib/auth/token-store"
import { leaveTo } from "@/lib/leave-to"
import { kyivSettings } from "@/test/calendar"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

vi.mock("@/lib/leave-to", () => ({ leaveTo: vi.fn() }))

const GOOGLE_PAGE = "https://accounts.google.com/o/oauth2/v2/auth?state=s"
const CALLBACK = "/login/google/callback?code=4%2Fabc&state=st"
const enabled = () => json(200, { enabled: true })

function requestsTo(fetchMock: ReturnType<typeof stubApi>, key: string) {
  return fetchMock.mock.calls
    .map(([request]) => request as Request)
    .filter((r) => `${r.method} ${new URL(r.url).pathname}` === key)
}

function keep(pending: Record<string, unknown>) {
  sessionStorage.setItem(GOOGLE_SIGN_IN_KEY, JSON.stringify(pending))
}

beforeEach(() => {
  vi.mocked(leaveTo).mockClear()
  sessionStorage.clear()
})

describe("Continue with Google", () => {
  it("is offered on the login and register pages when the server has Google", async () => {
    stubApi({ "GET /api/v1/auth/google/status": enabled })
    renderApp("/login")
    expect(
      await screen.findByRole("button", { name: "Continue with Google" })
    ).toBeInTheDocument()
  })

  it("is not offered without Google on the server", async () => {
    const fetchMock = stubApi({
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
    })
    renderApp("/register")
    await screen.findByRole("button", { name: "Create account" })
    await waitFor(() =>
      expect(
        requestsTo(fetchMock, "GET /api/v1/auth/google/status")
      ).toHaveLength(1)
    )
    expect(
      screen.queryByRole("button", { name: "Continue with Google" })
    ).not.toBeInTheDocument()
  })

  it("keeps the binding in this tab and leaves for Google's page", async () => {
    stubApi({
      "GET /api/v1/auth/google/status": enabled,
      "POST /api/v1/auth/google/authorize": () =>
        json(200, { url: GOOGLE_PAGE, binding: "bind-1" }),
    })
    renderApp({ pathname: "/login", state: { from: "/habits" } })

    await userEvent.click(
      await screen.findByRole("button", { name: "Continue with Google" })
    )

    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith(GOOGLE_PAGE))
    expect(JSON.parse(sessionStorage.getItem(GOOGLE_SIGN_IN_KEY)!)).toEqual({
      purpose: "login",
      binding: "bind-1",
      from: "/habits",
    })
  })
})

describe("Google's return page", () => {
  it("logs in with the code and the kept binding, once", async () => {
    keep({ purpose: "login", binding: "bind-1", from: "/no-such-page" })
    const fetchMock = stubApi({
      "POST /api/v1/auth/google/callback": () =>
        json(200, { access_token: "google-tok", token_type: "bearer" }),
      "GET /api/v1/users/me": () => json(200, testUser),
    })
    const { router } = renderApp(CALLBACK, { strict: true })

    await waitFor(() => expect(tokenStore.getToken()).toBe("google-tok"))
    const [sent] = requestsTo(fetchMock, "POST /api/v1/auth/google/callback")
    expect(await sent.json()).toEqual({
      code: "4/abc",
      state: "st",
      binding: "bind-1",
    })
    expect(
      requestsTo(fetchMock, "POST /api/v1/auth/google/callback")
    ).toHaveLength(1)
    expect(sessionStorage.getItem(GOOGLE_SIGN_IN_KEY)).toBeNull()
    // On to the page that asked for login.
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/no-such-page")
    )
  })

  it("signs nobody in when this tab did not start the sign-in", async () => {
    const fetchMock = stubApi({})
    renderApp(CALLBACK)

    expect(
      await screen.findByText(/started in another browser or tab/)
    ).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByRole("link", { name: "Back to login" })).toHaveAttribute(
      "href",
      "/login"
    )
  })

  it("says so when the user cancelled on Google's page", async () => {
    keep({ purpose: "login", binding: "bind-1" })
    const fetchMock = stubApi({})
    renderApp("/login/google/callback?error=access_denied&state=st")

    expect(
      await screen.findByText("Google sign-in was cancelled.")
    ).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(GOOGLE_SIGN_IN_KEY)).toBeNull()
  })

  it("shows the server's reason when the sign-in is refused", async () => {
    keep({ purpose: "login", binding: "bind-1" })
    stubApi({
      "POST /api/v1/auth/google/callback": () =>
        apiError(
          409,
          "account_not_confirmed",
          "An account with this email already exists, but its email was never confirmed."
        ),
    })
    renderApp(CALLBACK)

    expect(
      await screen.findByText(/its email was never confirmed/)
    ).toBeInTheDocument()
    expect(tokenStore.getToken()).toBeNull()
  })

  it("adds Google to the logged-in user and goes back to Settings", async () => {
    keep({ purpose: "link", binding: "bind-2" })
    const methods = {
      password: true,
      google: { email: "ann@gmail.com", linked_at: "2026-12-23T00:00:00Z" },
      google_available: true,
      passkeys: [],
    }
    const fetchMock = stubSettings({
      "POST /api/v1/auth/google/link/callback": () => json(200, methods),
      "GET /api/v1/auth/sign-in-methods": () => json(200, methods),
    })
    renderApp(CALLBACK, { token: "tok" })

    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    expect(
      await within(card).findByText(
        "Google added. You can sign in with it now."
      )
    ).toBeInTheDocument()
    const [sent] = requestsTo(
      fetchMock,
      "POST /api/v1/auth/google/link/callback"
    )
    expect(sent.headers.get("Authorization")).toBe("Bearer tok")
    expect((await sent.json()).binding).toBe("bind-2")
  })
})

/** The settings page's own requests, and the ones given. */
function stubSettings(extra: Record<string, Handler>) {
  return stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/users/me/settings": () => json(200, kyivSettings),
    "GET /api/v1/telegram": () =>
      json(200, {
        available: false,
        linked: false,
        username: null,
        linked_at: null,
      }),
    "GET /api/v1/integrations/google-calendar": () =>
      json(200, { available: false, connected: false }),
    ...extra,
  })
}

describe("Sign-in methods", () => {
  const googleOnly: SignInMethods = {
    password: false,
    google: { email: "ann@gmail.com", linked_at: "2026-12-23T00:00:00Z" },
    google_available: true,
    passkeys: [],
  }

  it("lets a Google-only user set a password, and not remove Google before", async () => {
    let methods = googleOnly
    const fetchMock = stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, methods),
      "POST /api/v1/auth/set-password": () => {
        methods = { ...methods, password: true }
        return new Response(null, { status: 204 })
      },
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })

    expect(
      await within(card).findByText(/Google is your only way to sign in/)
    ).toBeInTheDocument()
    expect(
      within(card).queryByRole("button", { name: "Disconnect" })
    ).not.toBeInTheDocument()
    // No password to change under Password and sessions.
    const security = screen.getByRole("region", {
      name: "Password and sessions",
    })
    expect(within(security).getByText(/no password yet/)).toBeInTheDocument()

    const user = userEvent.setup()
    await user.type(
      within(card).getByLabelText("New password"),
      "marble-heron-58"
    )
    await user.type(
      within(card).getByLabelText("Repeat the password"),
      "marble-heron-58"
    )
    await user.click(within(card).getByRole("button", { name: "Set password" }))

    expect(
      await within(card).findByText(
        "Password set. You can now log in with your email too."
      )
    ).toBeInTheDocument()
    const [sent] = requestsTo(fetchMock, "POST /api/v1/auth/set-password")
    expect(await sent.json()).toEqual({ new_password: "marble-heron-58" })
    expect(
      await within(card).findByRole("button", { name: "Disconnect" })
    ).toBeInTheDocument()
  })

  it("starts adding Google from Settings", async () => {
    stubSettings({
      "GET /api/v1/auth/sign-in-methods": () =>
        json(200, {
          password: true,
          google: null,
          google_available: true,
          passkeys: [],
        }),
      "POST /api/v1/auth/google/link/authorize": () =>
        json(200, { url: GOOGLE_PAGE, binding: "bind-3" }),
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })

    await userEvent.click(
      await within(card).findByRole("button", { name: "Add Google" })
    )

    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith(GOOGLE_PAGE))
    expect(JSON.parse(sessionStorage.getItem(GOOGLE_SIGN_IN_KEY)!)).toEqual({
      purpose: "link",
      binding: "bind-3",
    })
  })

  it("with two-step login on, asks for a code before adding Google (#395)", async () => {
    const fetchMock = stubSettings({
      "GET /api/v1/auth/sign-in-methods": () =>
        json(200, {
          password: true,
          google: null,
          google_available: true,
          passkeys: [],
        }),
      "GET /api/v1/auth/mfa": () =>
        json(200, {
          available: true,
          enabled: true,
          enabled_at: "2026-12-23T10:00:00Z",
          backup_codes_left: 10,
          reminder: false,
        }),
      "POST /api/v1/auth/google/link/authorize": () =>
        json(200, { url: GOOGLE_PAGE, binding: "bind-4" }),
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    const user = userEvent.setup()
    await screen.findByText("On")

    await user.click(
      await within(card).findByRole("button", { name: "Add Google" })
    )
    const form = within(card).getByRole("form", {
      name: "Confirm adding Google",
    })
    await user.click(
      within(form).getByRole("button", { name: "Use a code instead" })
    )
    // A new form for the code, so the field starts empty.
    await user.type(
      within(card).getByLabelText("Code from the app, or a backup code"),
      "abcde-fghjk"
    )
    await user.click(within(card).getByRole("button", { name: "Add Google" }))

    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith(GOOGLE_PAGE))
    const [sent] = requestsTo(
      fetchMock,
      "POST /api/v1/auth/google/link/authorize"
    )
    expect(await sent.json()).toEqual({ code: "abcde-fghjk" })
  })

  it("removes Google from a user with a password, after asking", async () => {
    let methods = { ...googleOnly, password: true }
    const fetchMock = stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, methods),
      "DELETE /api/v1/auth/google/link": () => {
        methods = { ...methods, google: null }
        return new Response(null, { status: 204 })
      },
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole("button", { name: "Disconnect" })
    )
    const dialog = await screen.findByRole("alertdialog")
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }))

    expect(
      await within(card).findByRole("button", { name: "Add Google" })
    ).toBeInTheDocument()
    expect(
      requestsTo(fetchMock, "DELETE /api/v1/auth/google/link")
    ).toHaveLength(1)
  })
})
