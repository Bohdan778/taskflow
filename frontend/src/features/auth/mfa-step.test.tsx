import { screen } from "@testing-library/react"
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

const VERIFY = "POST /api/v1/auth/mfa/verify"

const pending = () =>
  json(200, { mfa_required: true, mfa_token: "pending-tok", expires_in: 300 })

function wrongCode(attemptsLeft: number) {
  return json(400, {
    error: {
      code: "wrong_code",
      message: "The code is incorrect or was already used",
      details: { attempts_left: attemptsLeft },
    },
  })
}

function stub(verify: Handler) {
  const sent: unknown[] = []
  stubApi({
    "POST /api/v1/auth/login": pending,
    "GET /api/v1/users/me": () => json(200, testUser),
    [VERIFY]: async (request) => {
      sent.push(await request.clone().json())
      return verify(request)
    },
  })
  return sent
}

async function logInWithPassword() {
  const user = userEvent.setup()
  renderApp("/login")
  await user.type(await screen.findByLabelText("Email"), "ann@example.com")
  await user.type(screen.getByLabelText("Password"), "secret")
  await user.click(screen.getByRole("button", { name: "Log in" }))
  await screen.findByRole("heading", { level: 1, name: "Two-step login" })
  return user
}

function codeField() {
  return screen.getByRole("textbox")
}

describe("Two-step login (#210)", () => {
  it("asks for the app's code after the password and gives no token yet", async () => {
    stub(() => json(200, { access_token: "tok", token_type: "bearer" }))
    await logInWithPassword()

    expect(tokenStore.getToken()).toBeNull()
    const field = screen.getByLabelText("Code from your authenticator app")
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute("autocomplete", "one-time-code")
    expect(field).toHaveAttribute("inputmode", "numeric")
  })

  it("finishes the login with the code and lands on the dashboard", async () => {
    const sent = stub(() =>
      json(200, { access_token: "tok", token_type: "bearer" })
    )
    const user = await logInWithPassword()

    await user.type(codeField(), "123456")
    await user.click(screen.getByRole("button", { name: "Verify" }))

    expect(
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument()
    expect(tokenStore.getToken()).toBe("tok")
    expect(sent).toEqual([{ mfa_token: "pending-tok", code: "123456" }])
  })

  it("takes a code with a space, as some apps show it", async () => {
    const sent = stub(() =>
      json(200, { access_token: "tok", token_type: "bearer" })
    )
    const user = await logInWithPassword()

    await user.click(codeField())
    await user.paste("123 456")
    await user.click(screen.getByRole("button", { name: "Verify" }))

    await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    expect(sent).toEqual([{ mfa_token: "pending-tok", code: "123 456" }])
  })

  it("checks the code's shape before sending it", async () => {
    const sent = stub(() =>
      json(200, { access_token: "tok", token_type: "bearer" })
    )
    const user = await logInWithPassword()

    await user.type(codeField(), "12345")
    await user.click(screen.getByRole("button", { name: "Verify" }))

    expect(screen.getByText("The code has 6 digits.")).toBeInTheDocument()
    expect(sent).toEqual([])
  })

  it("says the code was wrong, and how many tries are left near the end", async () => {
    let left = 4
    stub(() => wrongCode(left--))
    const user = await logInWithPassword()

    await user.type(codeField(), "111111")
    await user.click(screen.getByRole("button", { name: "Verify" }))
    expect(
      await screen.findByText(
        "This code is incorrect. Check the app and try the newest code."
      )
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Verify" }))
    await user.click(screen.getByRole("button", { name: "Verify" }))
    expect(await screen.findByText(/2 tries left\./)).toBeInTheDocument()
    expect(codeField()).toHaveAttribute("aria-invalid", "true")
  })

  it("takes a backup code as typed from paper", async () => {
    const sent = stub(() =>
      json(200, { access_token: "tok", token_type: "bearer" })
    )
    const user = await logInWithPassword()

    await user.click(screen.getByRole("button", { name: "Use a backup code" }))
    const field = screen.getByLabelText("Backup code")
    expect(field).toHaveAttribute("autocomplete", "off")
    await user.type(field, "ABCDE-FGHJK")
    await user.click(screen.getByRole("button", { name: "Verify" }))

    await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    expect(sent).toEqual([{ mfa_token: "pending-tok", code: "ABCDE-FGHJK" }])
  })

  it("goes back to the password when the login expired", async () => {
    stub(() => apiError(400, "mfa_login_expired", "This login has expired."))
    const user = await logInWithPassword()

    await user.type(codeField(), "123456")
    await user.click(screen.getByRole("button", { name: "Verify" }))

    expect(
      await screen.findByRole("heading", { level: 1, name: "Login" })
    ).toBeInTheDocument()
    expect(
      screen.getByText("This login has expired. Log in again.")
    ).toBeInTheDocument()
  })

  it("goes back to the password after the last wrong code", async () => {
    stub(() => wrongCode(0))
    const user = await logInWithPassword()

    await user.type(codeField(), "123456")
    await user.click(screen.getByRole("button", { name: "Verify" }))

    expect(
      await screen.findByText("This login has expired. Log in again.")
    ).toBeInTheDocument()
  })

  it("Back to login returns to the password form", async () => {
    stub(() => json(200, { access_token: "tok", token_type: "bearer" }))
    const user = await logInWithPassword()

    await user.click(screen.getByRole("button", { name: "Back to login" }))

    expect(
      await screen.findByRole("heading", { level: 1, name: "Login" })
    ).toBeInTheDocument()
    expect(screen.queryByText(/has expired/)).toBeNull()
  })
})
