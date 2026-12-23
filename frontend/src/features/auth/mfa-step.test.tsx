import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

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

const ASK = "POST /api/v1/auth/mfa/telegram"
const STATUS = "POST /api/v1/auth/mfa/telegram/status"

const pending = (telegram = false) =>
  json(200, {
    mfa_required: true,
    mfa_token: "pending-tok",
    expires_in: 300,
    telegram,
  })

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
    "POST /api/v1/auth/login": () => pending(),
    "GET /api/v1/users/me": () => json(200, testUser),
    [VERIFY]: async (request) => {
      sent.push(await request.clone().json())
      return verify(request)
    },
  })
  return sent
}

async function logInWithPassword(user = userEvent.setup()) {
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

describe("Confirming a login in Telegram (#391)", () => {
  afterEach(() => vi.useRealTimers())

  const token = () => json(200, { access_token: "tok", token_type: "bearer" })
  const waiting = () => json(200, { status: "waiting" })
  const asked = () => json(200, { number: 47, expires_in: 300 })

  /** `ask` answers the button, `polls` the questions after it in turn; the
   * last one repeats. */
  function stubTelegram(ask: Handler, polls: Handler[] = [waiting]) {
    const calls: { path: string; body: unknown }[] = []
    const record =
      (path: string, handler: Handler): Handler =>
      async (request) => {
        calls.push({ path, body: await request.clone().json() })
        return handler(request)
      }
    let poll = 0
    stubApi({
      "POST /api/v1/auth/login": () => pending(true),
      "GET /api/v1/users/me": () => json(200, testUser),
      [VERIFY]: record("verify", token),
      [ASK]: record("ask", ask),
      [STATUS]: record("status", (request) =>
        polls[Math.min(poll++, polls.length - 1)](request)
      ),
    })
    return {
      calls,
      count: (path: string) => calls.filter((c) => c.path === path).length,
    }
  }

  function fakeTimerUser() {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  }

  const button = () =>
    screen.queryByRole("button", { name: "Confirm in Telegram" })

  it("is not offered when the server does not offer it", async () => {
    stub(token)
    await logInWithPassword()
    expect(button()).toBeNull()
  })

  it("sends nothing until the button is pressed, then shows the number", async () => {
    const { calls } = stubTelegram(asked)
    const user = await logInWithPassword()
    expect(calls).toEqual([])

    await user.click(button()!)

    const status = await screen.findByRole("status", {
      name: "Confirm in Telegram",
    })
    expect(status).toHaveTextContent("47")
    expect(status).toHaveTextContent("Waiting for your answer")
    expect(status).toHaveFocus()
    expect(button()).toBeNull()
    expect(calls[0]).toEqual({
      path: "ask",
      body: { mfa_token: "pending-tok" },
    })
    // The code stays usable.
    expect(codeField()).toBeEnabled()
  })

  it("logs in once the right number is tapped", async () => {
    const { calls, count } = stubTelegram(asked, [waiting, waiting, token])
    const user = await logInWithPassword(fakeTimerUser())
    await user.click(button()!)
    await screen.findByText("47")
    await waitFor(() => expect(count("status")).toBe(1))
    expect(tokenStore.getToken()).toBeNull()

    await act(() => vi.advanceTimersByTimeAsync(4100))

    expect(
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument()
    expect(tokenStore.getToken()).toBe("tok")
    expect(calls.at(-1)).toEqual({
      path: "status",
      body: { mfa_token: "pending-tok" },
    })
    await act(() => vi.advanceTimersByTimeAsync(6000))
    expect(count("status")).toBe(3)
  })

  it.each([
    ["mfa_login_denied", "This login was cancelled in Telegram."],
    ["mfa_login_expired", "This login has expired. Log in again."],
  ])("goes back to the password on %s", async (code, notice) => {
    stubTelegram(asked, [() => apiError(400, code, "x")])
    const user = await logInWithPassword()
    await user.click(button()!)

    expect(
      await screen.findByRole("heading", { level: 1, name: "Login" })
    ).toBeInTheDocument()
    expect(screen.getByText(notice)).toBeInTheDocument()
  })

  it.each([
    [
      "Telegram is down",
      () => apiError(503, "telegram_unreachable", "x"),
      "Telegram did not take the message. Use a code instead.",
    ],
    [
      "too many messages",
      () =>
        json(429, {
          error: {
            code: "rate_limited",
            message: "x",
            details: { retry_after: 600 },
          },
        }),
      "Too many attempts. Try again in 10 minutes.",
    ],
  ])("leaves the code when %s", async (_, ask, message) => {
    const { count } = stubTelegram(ask)
    const user = await logInWithPassword()
    await user.click(button()!)

    expect(await screen.findByRole("alert")).toHaveTextContent(message)
    expect(button()).toBeNull()
    expect(codeField()).toHaveFocus()
    expect(count("status")).toBe(0)

    await user.type(codeField(), "123456")
    await user.click(screen.getByRole("button", { name: "Verify" }))
    await screen.findByRole("heading", { level: 1, name: "Dashboard" })
  })

  it("goes back to the password when the login expired before the press", async () => {
    stubTelegram(() => apiError(400, "mfa_login_expired", "x"))
    const user = await logInWithPassword()
    await user.click(button()!)
    expect(
      await screen.findByText("This login has expired. Log in again.")
    ).toBeInTheDocument()
  })

  it("asks on after a question that failed", async () => {
    const broken = () => {
      throw new TypeError("Failed to fetch")
    }
    const { count } = stubTelegram(asked, [
      broken,
      () => apiError(500, "internal_error", "x"),
      token,
    ])
    const user = await logInWithPassword(fakeTimerUser())
    await user.click(button()!)
    await waitFor(() => expect(count("status")).toBe(1))
    await act(() => vi.advanceTimersByTimeAsync(4100))
    expect(
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    ).toBeInTheDocument()
  })

  it("lets a code be typed while Telegram is waited for", async () => {
    const { calls, count } = stubTelegram(asked)
    const user = await logInWithPassword(fakeTimerUser())
    await user.click(button()!)
    await waitFor(() => expect(count("status")).toBe(1))

    await user.click(codeField())
    await user.keyboard("123")
    await act(() => vi.advanceTimersByTimeAsync(2100))
    await user.keyboard("456")
    expect(codeField()).toHaveValue("123456")
    await user.click(screen.getByRole("button", { name: "Verify" }))
    await screen.findByRole("heading", { level: 1, name: "Dashboard" })
    expect(calls).toContainEqual({
      path: "verify",
      body: { mfa_token: "pending-tok", code: "123456" },
    })
  })

  it("does not call the login expired while its code is being checked", async () => {
    // The server used the login up for the code, and has not answered yet.
    let answer: (response: Response) => void = () => {}
    let used = false
    let polled = 0
    stubApi({
      "POST /api/v1/auth/login": () => pending(true),
      "GET /api/v1/users/me": () => json(200, testUser),
      [ASK]: asked,
      [STATUS]: async () => {
        polled++
        // The answer to a question sent before the code comes after it.
        await new Promise((resolve) => setTimeout(resolve, 500))
        return used ? apiError(400, "mfa_login_expired", "x") : waiting()
      },
      [VERIFY]: () => {
        used = true
        return new Promise<Response>((resolve) => (answer = resolve))
      },
    })
    const user = await logInWithPassword(fakeTimerUser())
    await user.click(button()!)
    await waitFor(() => expect(polled).toBe(1))
    await user.type(codeField(), "123456")
    await user.click(screen.getByRole("button", { name: "Verify" }))
    await act(() => vi.advanceTimersByTimeAsync(5000))

    expect(
      screen.getByRole("heading", { level: 1, name: "Two-step login" })
    ).toBeInTheDocument()
    await act(async () => answer(token()))
    await screen.findByRole("heading", { level: 1, name: "Dashboard" })
  })

  it("gets the number on another press when the first answer was lost", async () => {
    let first = true
    stubTelegram(() => {
      if (!first) return asked()
      first = false
      throw new TypeError("Failed to fetch")
    })
    const user = await logInWithPassword()
    await user.click(button()!)
    await screen.findByRole("alert")
    await user.click(button()!)
    expect(await screen.findByText("47")).toBeInTheDocument()
  })

  it("stops asking after Back to login", async () => {
    const { count } = stubTelegram(asked)
    const user = await logInWithPassword(fakeTimerUser())
    await user.click(button()!)
    await waitFor(() => expect(count("status")).toBe(1))
    await user.click(screen.getByRole("button", { name: "Back to login" }))
    await screen.findByRole("heading", { level: 1, name: "Login" })
    await act(() => vi.advanceTimersByTimeAsync(6000))
    expect(count("status")).toBe(1)
  })
})
