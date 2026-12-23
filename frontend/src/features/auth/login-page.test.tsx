import { act, screen, waitFor } from "@testing-library/react"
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

function stubLogin(login: Handler) {
  return stubApi({
    "POST /api/v1/auth/login": login,
    "GET /api/v1/users/me": () => json(200, testUser),
  })
}

const ok = () => json(200, { access_token: "tok", token_type: "bearer" })

function email() {
  return screen.getByLabelText("Email")
}
function password() {
  return screen.getByLabelText("Password")
}
function submit() {
  return screen.getByRole("button", { name: "Log in" })
}

async function fillAndSubmit(emailValue: string, passwordValue: string) {
  const user = userEvent.setup()
  await user.type(email(), emailValue)
  await user.type(password(), passwordValue)
  await user.click(submit())
  return user
}

describe("LoginPage", () => {
  it("asks for both fields on an empty submit, focuses email and sends nothing", async () => {
    const fetchMock = stubLogin(ok)
    renderApp("/login")

    await userEvent.click(submit())

    expect(screen.getByText("Enter your email.")).toBeInTheDocument()
    expect(screen.getByText("Enter your password.")).toBeInTheDocument()
    expect(email()).toHaveAttribute("aria-invalid", "true")
    expect(email()).toHaveFocus()
    // Only the question whether Forgot password can be offered (#208).
    expect(
      fetchMock.mock.calls.filter(([request]) => request.method !== "GET")
    ).toEqual([])
  })

  it("moves focus to the field only once it shows its error", async () => {
    // A screen reader announces the field when it gets focus: by then the
    // field must already be marked invalid and point at its message.
    renderApp("/login")
    await screen.findByRole("heading", { level: 1, name: "Login" })
    const atFocus: string[] = []
    email().addEventListener("focus", () =>
      atFocus.push(
        `${email().getAttribute("aria-invalid")} ${email().getAttribute("aria-describedby")}`
      )
    )

    await userEvent.click(submit())

    expect(atFocus).toEqual(["true email-error"])
  })

  it("does not flag an untouched field when the user tabs past it", async () => {
    stubLogin(ok)
    renderApp("/login")
    const user = userEvent.setup()

    await user.click(email())
    await user.tab()

    expect(screen.queryByText("Enter your email.")).toBeNull()
    expect(email()).not.toHaveAttribute("aria-invalid", "true")
  })

  it("checks a filled field when the user leaves it and clears the error once fixed", async () => {
    stubLogin(ok)
    renderApp("/login")
    const user = userEvent.setup()

    await user.type(email(), "ann")
    await user.tab()
    expect(screen.getByText("Enter a valid email address.")).toBeInTheDocument()

    await user.type(email(), "@example.com")
    expect(screen.queryByText("Enter a valid email address.")).toBeNull()
  })

  it("shows a loading state while logging in", async () => {
    stubLogin(() => new Promise(() => {}))
    renderApp("/login")

    await fillAndSubmit("ann@example.com", "secret")

    const button = screen.getByRole("button", { name: /Logging in/ })
    expect(button).toBeDisabled()
  })

  it("logs in with the trimmed email and lands on the dashboard", async () => {
    const fetchMock = stubLogin(ok)
    const { router } = renderApp("/login")

    await fillAndSubmit("  ann@example.com ", "secret")

    expect(
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/")
    expect(tokenStore.getToken()).toBe("tok")
    const loginRequest = fetchMock.mock.calls.find(([request]) =>
      request.url.endsWith("/auth/login")
    )![0]
    expect(await loginRequest.json()).toEqual({
      email: "ann@example.com",
      password: "secret",
    })
  })

  it("returns to the page that asked for login", async () => {
    stubLogin(ok)
    const { router } = renderApp("/tasks/42")
    await screen.findByRole("heading", { level: 1, name: "Login" })

    await fillAndSubmit("ann@example.com", "secret")

    // The task's panel over the Tasks page.
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/tasks/42")
  })

  it("says the email or password is wrong and keeps what was typed", async () => {
    stubLogin(() => apiError(401, "unauthorized", "Invalid email or password"))
    renderApp("/login")

    await fillAndSubmit("ann@example.com", "wrong-one")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Incorrect email or password."
    )
    expect(email()).toHaveValue("ann@example.com")
    expect(password()).toHaveValue("wrong-one")
    expect(submit()).toBeEnabled()
    expect(tokenStore.getState().endedBy).not.toBe("expired")
  })

  it("explains a network failure", async () => {
    stubLogin(() => Promise.reject(new TypeError("Failed to fetch")))
    renderApp("/login")

    await fillAndSubmit("ann@example.com", "secret")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not reach the server. Check your connection."
    )
  })

  it("puts server validation errors on their fields", async () => {
    stubLogin(() =>
      json(422, {
        error: {
          code: "validation_error",
          message: "Request validation failed",
          details: [
            {
              loc: ["body", "email"],
              msg: "value is not a valid email address",
              type: "value_error",
            },
          ],
        },
      })
    )
    renderApp("/login")

    await fillAndSubmit("ann@example.c", "secret")

    expect(
      await screen.findByText("value is not a valid email address")
    ).toBeInTheDocument()
    expect(email()).toHaveAttribute("aria-invalid", "true")
  })

  function stubExpiredSession() {
    stubApi({
      "GET /api/v1/users/me": () =>
        apiError(401, "unauthorized", "Invalid or expired token"),
    })
  }

  it("says the session expired after a rejected token", async () => {
    stubExpiredSession()
    renderApp("/tasks", { token: "stale" })

    expect(
      await screen.findByText("Your session has expired. Log in again.")
    ).toBeInTheDocument()
  })

  it("does not talk about expiry after a normal logout", async () => {
    renderApp("/login")

    await screen.findByRole("heading", { level: 1, name: "Login" })
    expect(screen.queryByText(/session has expired/)).toBeNull()
  })

  it("drops the expiry notice once the user moves on", async () => {
    stubExpiredSession()
    renderApp("/tasks", { token: "stale" })
    await screen.findByText(/session has expired/)

    await userEvent.click(screen.getByRole("link", { name: "Create one" }))
    await userEvent.click(await screen.findByRole("link", { name: "Log in" }))

    await screen.findByRole("heading", { level: 1, name: "Login" })
    expect(screen.queryByText(/session has expired/)).toBeNull()
  })

  it("does not call a link opened later in the tab an expired session", async () => {
    stubExpiredSession()
    const { router } = renderApp("/tasks", { token: "stale" })
    await screen.findByText(/session has expired/)

    await act(() => router.navigate("/projects"))

    await screen.findByRole("heading", { level: 1, name: "Login" })
    expect(screen.queryByText(/session has expired/)).toBeNull()
  })

  it("prefills the email and confirms the account after registration", async () => {
    renderApp({
      pathname: "/login",
      state: { email: "ann@example.com", registered: true },
    })

    expect(
      await screen.findByText("Your account was created. Log in to continue.")
    ).toBeInTheDocument()
    expect(email()).toHaveValue("ann@example.com")
  })

  it("shows and hides the password", async () => {
    renderApp("/login")
    const toggle = await screen.findByRole("button", { name: "Show password" })

    expect(toggle).toHaveAttribute("aria-pressed", "false")

    await userEvent.click(toggle)

    // A toggle button keeps its label; aria-pressed alone says it is on, so a
    // screen reader hears "Show password, pressed", not "Hide password, pressed".
    expect(password()).toHaveAttribute("type", "text")
    expect(toggle).toHaveAccessibleName("Show password")
    expect(toggle).toHaveAttribute("aria-pressed", "true")

    await userEvent.click(toggle)

    expect(password()).toHaveAttribute("type", "password")
    expect(toggle).toHaveAttribute("aria-pressed", "false")
  })

  it("uses autocomplete hints for password managers", async () => {
    renderApp("/login")

    await screen.findByRole("heading", { level: 1, name: "Login" })
    // "username" marks the sign-in identifier, so password managers pair it
    // with the saved password (Chrome's recommendation for login forms);
    // "webauthn" offers passkeys among the suggestions too (#211).
    expect(email()).toHaveAttribute("autocomplete", "username webauthn")
    expect(password()).toHaveAttribute("autocomplete", "current-password")
  })

  it("links to registration and keeps the page to return to", async () => {
    const { router } = renderApp("/tasks")
    await screen.findByRole("heading", { level: 1, name: "Login" })

    await userEvent.click(screen.getByRole("link", { name: "Create one" }))

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/register")
    )
    expect(router.state.location.state).toEqual({ from: "/tasks" })
  })
})
