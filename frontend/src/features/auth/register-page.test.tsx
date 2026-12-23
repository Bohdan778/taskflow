import { screen, waitFor } from "@testing-library/react"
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

const created = () => json(201, testUser)
const loggedIn = () => json(200, { access_token: "tok", token_type: "bearer" })

function stubRegister(register: Handler, login: Handler = loggedIn) {
  return stubApi({
    "POST /api/v1/auth/register": register,
    "POST /api/v1/auth/login": login,
    "GET /api/v1/users/me": () => json(200, testUser),
  })
}

function email() {
  return screen.getByLabelText("Email")
}
function password() {
  return screen.getByLabelText("Password")
}
function repeat() {
  return screen.getByLabelText("Repeat password")
}
function submit() {
  return screen.getByRole("button", { name: "Create account" })
}

async function fillAndSubmit(
  emailValue: string,
  passwordValue: string,
  repeatValue = passwordValue
) {
  const user = userEvent.setup()
  await user.type(email(), emailValue)
  await user.type(password(), passwordValue)
  if (repeatValue) await user.type(repeat(), repeatValue)
  await user.click(submit())
}

/** The meter's words and tip, once the estimator has loaded. */
async function strengthText() {
  const level = await screen.findByText(/^Strength:/, {}, { timeout: 10_000 })
  return level.closest("p")!.textContent
}

function requestsTo(
  fetchMock: ReturnType<typeof stubApi>,
  path: string
): Request[] {
  return fetchMock.mock.calls
    .map(([request]) => request)
    .filter((request) => new URL(request.url).pathname === path)
}

describe("RegisterPage", () => {
  it("states the password rules up front", async () => {
    renderApp("/register")

    expect(await screen.findByText("8 to 128 characters")).toBeInTheDocument()
    // Read out with the field, before anything goes wrong; no rule about
    // capitals, digits or symbols (#207).
    expect(password()).toHaveAccessibleDescription(
      "8 to 128 characters, not yet Not a common password, not yet"
    )
  })

  it("marks each rule once it is met", async () => {
    renderApp("/register")
    await screen.findByRole("heading", { level: 1, name: "Register" })

    await userEvent.type(email(), "annabelle@example.com")
    await userEvent.type(password(), "violet tram ladder 42")

    await waitFor(() =>
      expect(password()).toHaveAccessibleDescription(
        "8 to 128 characters, done Not a common password, done" +
          " Does not contain your email, done"
      )
    )
  })

  it("shows how strong the password is as it is typed, in words", async () => {
    renderApp("/register")
    await screen.findByRole("heading", { level: 1, name: "Register" })

    await userEvent.type(password(), "password")
    expect(await strengthText()).toMatch(/^Strength: Very weak\./)
    // The meter is a live region: the change is announced.
    expect(
      screen.getByText(/^Strength:/).closest("[aria-live]")
    ).toHaveAttribute("aria-live", "polite")

    await userEvent.clear(password())
    await userEvent.type(password(), "violet tram ladder 42")
    await waitFor(() =>
      expect(screen.getByText(/^Strength:/).textContent).toBe(
        "Strength: Strong."
      )
    )
  }, 20_000)

  it("gives a tip for a weak password", async () => {
    renderApp("/register")
    await screen.findByRole("heading", { level: 1, name: "Register" })

    await userEvent.type(password(), "12345678")

    expect(await strengthText()).toMatch(/heavily used password/)
    // Only the level is announced: the tip changes on nearly every key.
    expect(screen.getByText(/^Strength:/)).toHaveAttribute(
      "aria-live",
      "polite"
    )
    expect(screen.getByText(/^Strength:/)).not.toHaveTextContent("heavily")
    expect(
      screen.getByText("Not a common password", { exact: false })
    ).toHaveTextContent("Not a common password, not yet")
  }, 20_000)

  it("refuses a password holding the email before sending anything", async () => {
    const fetchMock = stubRegister(created)
    renderApp("/register")

    await fillAndSubmit("annabelle@example.com", "annabelle-2024!")

    expect(
      screen.getByText("The password must not contain your email.")
    ).toBeInTheDocument()
    expect(password()).toHaveFocus()
    expect(requestsTo(fetchMock, "/api/v1/auth/register")).toHaveLength(0)
  })

  it("does not send passwords that differ, and says so by the repeat", async () => {
    const fetchMock = stubRegister(created)
    renderApp("/register")

    await fillAndSubmit("ann@example.com", "long-enough", "long-enougj")

    expect(screen.getByText("The passwords differ.")).toBeInTheDocument()
    expect(repeat()).toHaveAttribute("aria-invalid", "true")
    expect(repeat()).toHaveAccessibleDescription("The passwords differ.")
    expect(repeat()).toHaveFocus()
    expect(requestsTo(fetchMock, "/api/v1/auth/register")).toHaveLength(0)
  })

  it("asks for the repeat when it is empty", async () => {
    const fetchMock = stubRegister(created)
    renderApp("/register")

    await fillAndSubmit("ann@example.com", "long-enough", "")

    expect(screen.getByText("Repeat the password.")).toBeInTheDocument()
    expect(requestsTo(fetchMock, "/api/v1/auth/register")).toHaveLength(0)
  })

  it("clears the repeat's error once the passwords match", async () => {
    stubRegister(created)
    renderApp("/register")
    await fillAndSubmit("ann@example.com", "long-enough", "long-enougj")

    await userEvent.type(repeat(), "{Backspace}h")

    expect(screen.queryByText("The passwords differ.")).toBeNull()
  })

  it("shows a common or leaked password the server refuses by the field", async () => {
    stubRegister(() =>
      json(422, {
        error: {
          code: "weak_password",
          message: "The password is not allowed",
          details: [
            {
              loc: ["body", "password"],
              msg: "This password has appeared in a data breach. Choose a different one.",
              type: "password_breached",
            },
          ],
        },
      })
    )
    renderApp("/register")

    await fillAndSubmit("ann@example.com", "sunflower-river-7")

    expect(
      await screen.findByText(
        "This password has appeared in a data breach. Choose a different one."
      )
    ).toBeInTheDocument()
    expect(password()).toHaveAttribute("aria-invalid", "true")
    expect(password()).toHaveFocus()
  })

  it("takes a long passphrase", async () => {
    const fetchMock = stubRegister(created)
    renderApp("/register")
    const phrase = "the quick brown fox naps under a warm lamp by the sea"

    await fillAndSubmit("ann@example.com", phrase)

    await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    const [register] = requestsTo(fetchMock, "/api/v1/auth/register")
    expect(await register!.json()).toEqual({
      email: "ann@example.com",
      password: phrase,
    })
  })

  it("describes the password field by its error once there is one", async () => {
    renderApp("/register")
    await screen.findByRole("heading", { level: 1, name: "Register" })

    await userEvent.type(password(), "short")
    await userEvent.tab()

    expect(password()).toHaveAccessibleDescription("Use at least 8 characters.")
  })

  it("rejects a short password before sending anything", async () => {
    const fetchMock = stubRegister(created)
    renderApp("/register")

    await fillAndSubmit("ann@example.com", "1234567")

    expect(screen.getByText("Use at least 8 characters.")).toBeInTheDocument()
    expect(password()).toHaveAttribute("aria-invalid", "true")
    expect(password()).toHaveFocus()
    expect(requestsTo(fetchMock, "/api/v1/auth/register")).toHaveLength(0)
  })

  it("creates the account, logs in and lands on the dashboard", async () => {
    const fetchMock = stubRegister(created)
    const { router } = renderApp("/register")

    await fillAndSubmit(" ann@example.com ", "long-enough")

    expect(
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/")
    expect(tokenStore.getToken()).toBe("tok")
    const sent = { email: "ann@example.com", password: "long-enough" }
    const [register] = requestsTo(fetchMock, "/api/v1/auth/register")
    const [login] = requestsTo(fetchMock, "/api/v1/auth/login")
    expect(await register!.json()).toEqual(sent)
    expect(await login!.json()).toEqual(sent)
  })

  it("returns to the page that asked for login", async () => {
    stubRegister(created)
    const { router } = renderApp({
      pathname: "/register",
      state: { from: "/tasks" },
    })

    await fillAndSubmit("ann@example.com", "long-enough")

    expect(
      await screen.findByRole("heading", { level: 1, name: "Tasks" })
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/tasks")
  })

  it("shows a loading state while creating the account", async () => {
    stubRegister(() => new Promise(() => {}))
    renderApp("/register")

    await fillAndSubmit("ann@example.com", "long-enough")

    expect(
      screen.getByRole("button", { name: /Creating account/ })
    ).toBeDisabled()
  })

  it("marks the email when it is already registered and keeps the input", async () => {
    stubRegister(() => apiError(409, "conflict", "Email already registered"))
    renderApp("/register")

    await fillAndSubmit("ann@example.com", "long-enough")

    expect(
      await screen.findByText("An account with this email already exists.")
    ).toBeInTheDocument()
    expect(email()).toHaveAttribute("aria-invalid", "true")
    expect(email()).toHaveValue("ann@example.com")
    expect(password()).toHaveValue("long-enough")
    expect(screen.getByRole("link", { name: "Log in" })).toBeInTheDocument()
  })

  it("offers to log in instead when the email is taken, keeping the email", async () => {
    stubRegister(() => apiError(409, "conflict", "Email already registered"))
    const { router } = renderApp({
      pathname: "/register",
      state: { from: "/tasks" },
    })
    await fillAndSubmit("ann@example.com", "long-enough")

    await userEvent.click(
      await screen.findByRole("link", { name: "Log in instead" })
    )

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"))
    expect(email()).toHaveValue("ann@example.com")
    expect(router.state.location.state).toEqual({
      from: "/tasks",
      email: "ann@example.com",
    })
    // The account was not created by this form: no such claim on /login.
    expect(screen.queryByText(/account was created/)).toBeNull()
  })

  it("puts server validation errors on their fields", async () => {
    stubRegister(() =>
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
    renderApp("/register")

    await fillAndSubmit("ann@example.c", "long-enough")

    expect(
      await screen.findByText("value is not a valid email address")
    ).toBeInTheDocument()
  })

  it("explains a network failure", async () => {
    stubRegister(() => Promise.reject(new TypeError("Failed to fetch")))
    renderApp("/register")

    await fillAndSubmit("ann@example.com", "long-enough")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not reach the server. Check your connection."
    )
  })

  it("sends the user to log in when the account was created but login failed", async () => {
    // Retrying the form would only get "already registered" now.
    stubRegister(created, () => Promise.reject(new TypeError("offline")))
    const { router } = renderApp({
      pathname: "/register",
      state: { from: "/tasks" },
    })

    await fillAndSubmit("ann@example.com", "long-enough")

    expect(
      await screen.findByText("Your account was created. Log in to continue.")
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/login")
    expect(email()).toHaveValue("ann@example.com")
    expect(password()).toHaveValue("")
    expect(tokenStore.getToken()).toBeNull()
    // Logging in from there still returns to the original page.
    expect(router.state.location.state).toMatchObject({ from: "/tasks" })
  })

  it("uses autocomplete hints for a new account", async () => {
    renderApp("/register")

    await screen.findByRole("heading", { level: 1, name: "Register" })
    expect(email()).toHaveAttribute("autocomplete", "email")
    expect(password()).toHaveAttribute("autocomplete", "new-password")
    expect(repeat()).toHaveAttribute("autocomplete", "new-password")
  })

  it("links to login and keeps the page to return to", async () => {
    const { router } = renderApp({
      pathname: "/register",
      state: { from: "/tasks" },
    })
    await screen.findByRole("heading", { level: 1, name: "Register" })

    await userEvent.click(screen.getByRole("link", { name: "Log in" }))

    await waitFor(() => expect(router.state.location.pathname).toBe("/login"))
    expect(router.state.location.state).toEqual({ from: "/tasks" })
  })
})
