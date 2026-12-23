import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { tokenStore } from "@/lib/auth/token-store"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

// The pages and banner of #208: Forgot password, the links of emails and
// the request to confirm the address.

const mailOn = () => json(200, { enabled: true })
const mailOff = () => json(200, { enabled: false })
const accepted = () => new Response(null, { status: 202 })
const noContent = () => new Response(null, { status: 204 })

async function bodyOf(fetchMock: ReturnType<typeof stubApi>, path: string) {
  const call = fetchMock.mock.calls.find(([request]) =>
    new URL((request as Request).url).pathname.endsWith(path)
  )
  return call ? await (call[0] as Request).clone().json() : undefined
}

describe("Forgot password", () => {
  it("is offered on the login page when the server sends emails", async () => {
    stubApi({ "GET /api/v1/auth/mail-status": mailOn })
    const { router } = renderApp("/login")
    await userEvent.type(screen.getByLabelText("Email"), "ann@example.com")
    await userEvent.click(
      await screen.findByRole("link", { name: "Forgot password?" })
    )
    expect(router.state.location.pathname).toBe("/forgot-password")
    // The email typed at login comes along.
    expect(screen.getByLabelText("Email")).toHaveValue("ann@example.com")
  })

  it("comes after the password in the tab order", async () => {
    stubApi({ "GET /api/v1/auth/mail-status": mailOn })
    renderApp("/login")
    await screen.findByRole("link", { name: "Forgot password?" })
    await userEvent.click(screen.getByLabelText("Email"))
    await userEvent.tab()
    expect(screen.getByLabelText("Password")).toHaveFocus()
  })

  it("is not offered when the server sends no emails", async () => {
    stubApi({ "GET /api/v1/auth/mail-status": mailOff })
    renderApp("/login")
    await screen.findByRole("heading", { name: "Login" })
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "Forgot password?" })
      ).not.toBeInTheDocument()
    )
  })

  // The bot (#391) and the security emails send the owner here, maybe in a
  // browser where they are logged in.
  it("opens when logged in too", async () => {
    stubApi({ "GET /api/v1/users/me": () => json(200, testUser) })
    const { router } = renderApp("/forgot-password", { token: "t" })
    expect(
      await screen.findByRole("heading", { level: 1, name: "Forgot password" })
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/forgot-password")
  })

  it("says the same whether or not the account exists", async () => {
    const fetchMock = stubApi({ "POST /api/v1/auth/forgot-password": accepted })
    renderApp("/forgot-password")
    await userEvent.type(screen.getByLabelText("Email"), "ann@example.com")
    await userEvent.click(screen.getByRole("button", { name: "Send link" }))

    expect(
      await screen.findByRole("heading", { name: "Check your email" })
    ).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent(
      "If ann@example.com belongs to a TaskFlow account with a confirmed address"
    )
    expect(await bodyOf(fetchMock, "/forgot-password")).toEqual({
      email: "ann@example.com",
    })
  })

  it("checks the email before sending anything", async () => {
    const fetchMock = stubApi({ "POST /api/v1/auth/forgot-password": accepted })
    renderApp("/forgot-password")
    await userEvent.click(screen.getByRole("button", { name: "Send link" }))
    expect(screen.getByText("Enter your email.")).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("says when there were too many requests", async () => {
    stubApi({
      "POST /api/v1/auth/forgot-password": () =>
        json(429, {
          error: {
            code: "too_many_requests",
            message: "Too many attempts.",
            details: { retry_after: 600 },
          },
        }),
    })
    renderApp("/forgot-password")
    await userEvent.type(screen.getByLabelText("Email"), "ann@example.com")
    await userEvent.click(screen.getByRole("button", { name: "Send link" }))
    expect(
      await screen.findByText("Too many attempts. Try again in 10 minutes.")
    ).toBeInTheDocument()
  })
})

describe("Set a new password", () => {
  async function fill(password: string, repeat = password) {
    await userEvent.type(screen.getByLabelText("New password"), password)
    await userEvent.type(screen.getByLabelText("Repeat new password"), repeat)
    await userEvent.click(screen.getByRole("button", { name: "Set password" }))
  }

  it("sets it with the link's token, logs out here and goes to login", async () => {
    const fetchMock = stubApi({
      "POST /api/v1/auth/reset-password": noContent,
      "GET /api/v1/auth/mail-status": mailOn,
    })
    const { router } = renderApp("/reset-password#token=abc123", {
      token: "old-session",
    })
    await fill("marble heron lantern")

    expect(
      await screen.findByText(/Your password was changed, and every device/)
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/login")
    expect(tokenStore.getToken()).toBeNull()
    expect(await bodyOf(fetchMock, "/reset-password")).toEqual({
      token: "abc123",
      new_password: "marble heron lantern",
    })
  })

  it("takes the token of a newer link opened in the same tab", async () => {
    const fetchMock = stubApi({ "POST /api/v1/auth/reset-password": noContent })
    const { router } = renderApp("/reset-password#token=first")
    await screen.findByRole("heading", { name: "Set a new password" })
    await act(() => router.navigate("/reset-password#token=second"))
    await fill("marble heron lantern")
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"))
    expect(await bodyOf(fetchMock, "/reset-password")).toEqual({
      token: "second",
      new_password: "marble heron lantern",
    })
  })

  it("drops the token from the address at once", async () => {
    stubApi({})
    const { router } = renderApp("/reset-password#token=abc123")
    await screen.findByRole("heading", { name: "Set a new password" })
    await waitFor(() => expect(router.state.location.hash).toBe(""))
    expect(router.state.location.pathname).toBe("/reset-password")
    // The form still has it.
    expect(
      screen.queryByText(/This link is invalid or has expired/)
    ).not.toBeInTheDocument()
  })

  it("shows the server's refusal of the new password beside the field", async () => {
    stubApi({
      "POST /api/v1/auth/reset-password": () =>
        json(422, {
          error: {
            code: "weak_password",
            message: "The password is not allowed",
            details: [
              {
                loc: ["body", "new_password"],
                msg: "This password is too common.",
                type: "password_common",
              },
            ],
          },
        }),
    })
    renderApp("/reset-password#token=abc123")
    await fill("12345678")
    expect(
      await screen.findByText("This password is too common.")
    ).toBeInTheDocument()
    expect(screen.getByLabelText("New password")).toHaveAttribute(
      "aria-invalid",
      "true"
    )
  })

  it("says when the link no longer works", async () => {
    stubApi({
      "POST /api/v1/auth/reset-password": () =>
        apiError(400, "invalid_token", "This link is invalid or has expired"),
    })
    renderApp("/reset-password#token=used")
    await fill("marble heron lantern")
    expect(
      await screen.findByText(/This link is invalid or has expired/)
    ).toBeInTheDocument()
    expect(
      screen.getByRole("link", { name: "Forgot password" })
    ).toBeInTheDocument()
  })

  it("sends nothing without a token in the link", async () => {
    const fetchMock = stubApi({})
    renderApp("/reset-password")
    expect(
      screen.getByText(/This link is invalid or has expired/)
    ).toBeInTheDocument()
    await fill("marble heron lantern")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("Confirm email", () => {
  it("confirms once, even in StrictMode, and drops the token from the address", async () => {
    const verify = (() => noContent()) as Handler
    const fetchMock = stubApi({ "POST /api/v1/auth/verify-email": verify })
    const { router } = renderApp("/verify-email#token=tok-1", { strict: true })

    expect(
      await screen.findByText("Your email is confirmed. Thank you!")
    ).toBeInTheDocument()
    const posts = fetchMock.mock.calls.filter(
      ([request]) => (request as Request).method === "POST"
    )
    expect(posts).toHaveLength(1)
    expect(await bodyOf(fetchMock, "/verify-email")).toEqual({ token: "tok-1" })
    expect(router.state.location.hash).toBe("")
    expect(screen.getByRole("link", { name: "Log in" })).toBeInTheDocument()
  })

  it("confirms a newer link opened in the same tab", async () => {
    const tokens: string[] = []
    stubApi({
      "POST /api/v1/auth/verify-email": async (request) => {
        const { token } = (await request.json()) as { token: string }
        tokens.push(token)
        return token === "old"
          ? apiError(
              400,
              "invalid_token",
              "This link is invalid or has expired"
            )
          : noContent()
      },
    })
    const { router } = renderApp("/verify-email#token=old")
    expect(
      await screen.findByText(/This link is invalid or has expired/)
    ).toBeInTheDocument()

    // Only the hash changes: the page is not loaded again.
    await act(() => router.navigate("/verify-email#token=new"))
    expect(
      await screen.findByText("Your email is confirmed. Thank you!")
    ).toBeInTheDocument()
    expect(tokens).toEqual(["old", "new"])
  })

  it("leads back into the app when logged in", async () => {
    stubApi({
      "POST /api/v1/auth/verify-email": noContent,
      "GET /api/v1/users/me": () => json(200, testUser),
    })
    renderApp("/verify-email#token=tok-1", { token: "tok" })
    expect(
      await screen.findByRole("link", { name: "Go to TaskFlow" })
    ).toBeInTheDocument()
  })

  it("says when the link no longer works", async () => {
    stubApi({
      "POST /api/v1/auth/verify-email": () =>
        apiError(400, "invalid_token", "This link is invalid or has expired"),
    })
    renderApp("/verify-email#token=old")
    expect(
      await screen.findByText(
        /This link is invalid or has expired.*Log in to send a new one/
      )
    ).toBeInTheDocument()
  })
})

describe("The request to confirm the address", () => {
  const unconfirmed = { ...testUser, email_verified_at: null }

  it("asks until the address is confirmed and sends the link again", async () => {
    const fetchMock = stubApi({
      "GET /api/v1/users/me": () => json(200, unconfirmed),
      "GET /api/v1/auth/mail-status": mailOn,
      "POST /api/v1/auth/verify-email/resend": accepted,
    })
    renderApp("/", { token: "tok" })

    const banner = await screen.findByRole("region", {
      name: "Confirm your email",
    })
    expect(banner).toHaveTextContent("ann@example.com")
    await userEvent.click(
      within(banner).getByRole("button", { name: "Send again" })
    )
    expect(
      await within(banner).findByText(
        "Sent. The newest link replaces the older ones."
      )
    ).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some(([request]) =>
        (request as Request).url.endsWith("/verify-email/resend")
      )
    ).toBe(true)
  })

  it("is not shown when the server sends no emails", async () => {
    stubApi({
      "GET /api/v1/users/me": () => json(200, unconfirmed),
      "GET /api/v1/auth/mail-status": mailOff,
    })
    renderApp("/", { token: "tok" })
    await screen.findByRole("heading", { name: "Dashboard" })
    expect(
      screen.queryByRole("region", { name: "Confirm your email" })
    ).not.toBeInTheDocument()
  })

  it("is not shown for a confirmed address", async () => {
    stubApi({ "GET /api/v1/users/me": () => json(200, testUser) })
    renderApp("/", { token: "tok" })
    await screen.findByRole("heading", { name: "Dashboard" })
    expect(
      screen.queryByRole("region", { name: "Confirm your email" })
    ).not.toBeInTheDocument()
  })
})
