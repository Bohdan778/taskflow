import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { kyivSettings } from "@/test/calendar"
import { tokenStore } from "@/lib/auth/token-store"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

const CHANGE = "POST /api/v1/auth/change-password"
const LOGOUT_ALL = "POST /api/v1/auth/logout-all"

/** The settings page's own requests, and the security ones given. */
function stubSecurity(extra: Record<string, Handler> = {}) {
  const sent: unknown[] = []
  const fetchMock = stubApi({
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
    [CHANGE]: async (request) => {
      sent.push(await request.json())
      return json(200, { access_token: "new-tok", token_type: "bearer" })
    },
    [LOGOUT_ALL]: () => new Response(null, { status: 204 }),
    ...extra,
  })
  return { sent, fetchMock }
}

async function renderSecurity() {
  renderApp("/settings", { token: "tok" })
  return screen.findByRole("region", { name: "Password and sessions" })
}

async function fillPasswords(
  region: HTMLElement,
  current: string,
  next: string,
  repeat = next
) {
  const user = userEvent.setup()
  if (current)
    await user.type(within(region).getByLabelText("Current password"), current)
  if (next) await user.type(within(region).getByLabelText("New password"), next)
  if (repeat)
    await user.type(
      within(region).getByLabelText("Repeat the new password"),
      repeat
    )
  await user.click(
    within(region).getByRole("button", { name: "Change password" })
  )
  return user
}

describe("Password and sessions card", () => {
  it("changes the password and goes on with the new token", async () => {
    const { sent } = stubSecurity()
    const region = await renderSecurity()

    await fillPasswords(region, "old-password", "new-password-1")

    expect(
      await within(region).findByText(
        "Password changed. Other devices are logged out."
      )
    ).toBeVisible()
    expect(sent).toEqual([
      { current_password: "old-password", new_password: "new-password-1" },
    ])
    expect(tokenStore.getToken()).toBe("new-tok")
    // The fields are emptied: the passwords just sent are not kept on screen.
    expect(within(region).getByLabelText("Current password")).toHaveValue("")
    expect(within(region).getByLabelText("New password")).toHaveValue("")
  })

  it("announces the change in a status that stays put, and puts the focus back on the form", async () => {
    stubSecurity()
    const region = await renderSecurity()
    // The live region exists before the change, so a screen reader hears
    // the text that appears in it.
    const status = within(region).getByRole("status")

    await fillPasswords(region, "old-password", "new-password-1")

    await waitFor(() =>
      expect(status).toHaveTextContent(
        "Password changed. Other devices are logged out."
      )
    )
    expect(status).toBeInTheDocument()
    expect(within(region).getByLabelText("Current password")).toHaveFocus()
  })

  it("says that a password change disconnects Telegram and Google", async () => {
    stubSecurity()
    const region = await renderSecurity()

    expect(
      within(region).getByText(
        "Changing the password logs you out on every other device and disconnects Telegram, Google Calendar, Google sign-in and passkeys."
      )
    ).toBeVisible()
    expect(within(region).queryByText(/stay connected/)).toBeNull()
  })

  it("says before logging out everywhere that Telegram and Google Calendar go too", async () => {
    stubSecurity()
    const region = await renderSecurity()
    const user = userEvent.setup()

    await user.click(
      within(region).getByRole("button", { name: "Log out of all devices" })
    )
    const dialog = await screen.findByRole("alertdialog", {
      name: "Log out of all devices?",
    })

    expect(dialog).toHaveAccessibleDescription(
      "Every device, this one included, will need to log in again, and Telegram and Google Calendar will be disconnected. If you have a password, Google sign-in is removed too, and the password stays the same. Passkeys are removed unless they are your only way to sign in."
    )
  })

  it("loads the page's data again with the new token", async () => {
    const { fetchMock } = stubSecurity()
    const region = await renderSecurity()
    const loadsOfMe = () =>
      fetchMock.mock.calls.filter(
        ([request]) => new URL(request.url).pathname === "/api/v1/users/me"
      )
    const before = loadsOfMe().length

    await fillPasswords(region, "old-password", "new-password-1")

    // A request that was under way with the old token got a 401; this one
    // goes with the new token.
    await waitFor(() => expect(loadsOfMe().length).toBeGreaterThan(before))
    const [last] = loadsOfMe().at(-1)!
    expect(last.headers.get("Authorization")).toBe("Bearer new-tok")
  })

  it("shows the request running and sends it only once", async () => {
    let answer: (response: Response) => void = () => {}
    const { sent } = stubSecurity({
      [CHANGE]: async (request) => {
        sent.push(await request.json())
        return new Promise((resolve) => (answer = resolve))
      },
    })
    const region = await renderSecurity()

    const user = await fillPasswords(region, "old-password", "new-password-1")
    const button = within(region).getByRole("button", { name: "Changing…" })
    expect(button).toHaveAttribute("aria-disabled", "true")
    await user.click(button)

    expect(sent).toHaveLength(1)
    answer(json(200, { access_token: "new-tok", token_type: "bearer" }))
    expect(
      await within(region).findByRole("button", { name: "Change password" })
    ).toBeEnabled()
  })

  it("checks the fields before sending anything", async () => {
    const { fetchMock } = stubSecurity()
    const region = await renderSecurity()

    await fillPasswords(region, "", "short", "other")

    expect(
      within(region).getByText("Enter your current password.")
    ).toBeVisible()
    expect(within(region).getByText("Use at least 8 characters.")).toBeVisible()
    expect(within(region).getByText("The passwords differ.")).toBeVisible()
    expect(within(region).getByLabelText("Current password")).toHaveFocus()
    expect(
      fetchMock.mock.calls.some(
        ([request]) =>
          new URL(request.url).pathname === "/api/v1/auth/change-password"
      )
    ).toBe(false)
  })

  it("drops the repeat's error once the new password is fixed to match it", async () => {
    stubSecurity()
    const region = await renderSecurity()

    const user = await fillPasswords(
      region,
      "old-password",
      "new-password-1",
      "new-password-2"
    )
    expect(within(region).getByText("The passwords differ.")).toBeVisible()

    const next = within(region).getByLabelText("New password")
    await user.clear(next)
    await user.type(next, "new-password-2")

    expect(within(region).queryByText("The passwords differ.")).toBeNull()
    expect(
      within(region).getByLabelText("Repeat the new password")
    ).not.toHaveAttribute("aria-invalid")
  })

  it("says so at the field when the current password is wrong, and stays logged in", async () => {
    stubSecurity({
      [CHANGE]: () =>
        apiError(400, "wrong_password", "Current password is incorrect"),
    })
    const region = await renderSecurity()

    await fillPasswords(region, "not-mine", "new-password-1")

    expect(
      await within(region).findByText("This is not your current password.")
    ).toBeVisible()
    expect(within(region).getByLabelText("Current password")).toHaveAttribute(
      "aria-invalid",
      "true"
    )
    expect(tokenStore.getToken()).toBe("tok")
    expect(
      within(region).queryByText(
        "Password changed. Other devices are logged out."
      )
    ).not.toBeInTheDocument()
  })

  it("says how long to wait after too many attempts", async () => {
    stubSecurity({
      [CHANGE]: () =>
        json(429, {
          error: {
            code: "too_many_requests",
            message: "Too many attempts. Try again in 15 minutes.",
            details: { retry_after: 840 },
          },
        }),
    })
    const region = await renderSecurity()

    await fillPasswords(region, "old-password", "new-password-1")

    expect(
      await within(region).findByText(
        "Too many attempts. Try again in 14 minutes."
      )
    ).toBeVisible()
  })

  it("shows the server's message for the new password", async () => {
    stubSecurity({
      [CHANGE]: () =>
        json(422, {
          error: {
            code: "validation_error",
            message: "Request validation failed",
            details: [
              {
                loc: ["body", "new_password"],
                msg: "String should have at most 128 characters",
                type: "string_too_long",
              },
            ],
          },
        }),
    })
    const region = await renderSecurity()

    await fillPasswords(region, "old-password", "new-password-1")

    expect(
      await within(region).findByText(
        "String should have at most 128 characters"
      )
    ).toBeVisible()
  })

  it("shows the rules and the strength of the new password (#207)", async () => {
    stubSecurity()
    const region = await renderSecurity()
    const next = within(region).getByLabelText("New password")

    await userEvent.type(next, "violet tram ladder 42")

    // ann@example.com is the user's email: a password must not hold it.
    await waitFor(() =>
      expect(next).toHaveAccessibleDescription(
        "8 to 128 characters, done Not a common password, done" +
          " Does not contain your email, done"
      )
    )
    expect(
      await within(region).findByText(/^Strength:/, {}, { timeout: 10_000 })
    ).toHaveTextContent("Strength: Strong.")
  }, 20_000)

  it("refuses a new password holding the email before sending it", async () => {
    const { sent } = stubSecurity()
    const region = await renderSecurity()
    // The user's email arrives with the page.
    await waitFor(() =>
      expect(
        within(region).getByText("Does not contain your email")
      ).toBeInTheDocument()
    )

    await fillPasswords(region, "old-password", "my-ann@example.com-2")

    expect(
      within(region).getByText("The password must not contain your email.")
    ).toBeVisible()
    expect(sent).toHaveLength(0)
  })

  it("shows a common or leaked new password the server refuses by the field", async () => {
    stubSecurity({
      [CHANGE]: () =>
        json(422, {
          error: {
            code: "weak_password",
            message: "The password is not allowed",
            details: [
              {
                loc: ["body", "new_password"],
                msg: "This password is too common. Choose one that is harder to guess.",
                type: "password_common",
              },
            ],
          },
        }),
    })
    const region = await renderSecurity()

    await fillPasswords(region, "old-password", "qwertyuiop")

    expect(
      await within(region).findByText(
        "This password is too common. Choose one that is harder to guess."
      )
    ).toBeVisible()
    expect(within(region).getByLabelText("New password")).toHaveFocus()
  })

  it("logs out of every device, this one too, after asking", async () => {
    const { fetchMock } = stubSecurity()
    const region = await renderSecurity()
    const user = userEvent.setup()

    await user.click(
      within(region).getByRole("button", { name: "Log out of all devices" })
    )
    const dialog = await screen.findByRole("alertdialog", {
      name: "Log out of all devices?",
    })
    await user.click(
      within(dialog).getByRole("button", { name: "Log out everywhere" })
    )

    await waitFor(() => expect(tokenStore.getToken()).toBeNull())
    expect(tokenStore.getState().endedBy).toBe("logout")
    expect(
      await screen.findByRole("heading", { level: 1, name: "Login" })
    ).toBeVisible()
    expect(
      fetchMock.mock.calls.filter(
        ([request]) =>
          new URL(request.url).pathname === "/api/v1/auth/logout-all"
      )
    ).toHaveLength(1)
  })

  it("shows logging out running and keeps the focus on the button", async () => {
    let answer: (response: Response) => void = () => {}
    const { fetchMock } = stubSecurity({
      [LOGOUT_ALL]: () => new Promise((resolve) => (answer = resolve)),
    })
    const region = await renderSecurity()
    const user = userEvent.setup()

    await user.click(
      within(region).getByRole("button", { name: "Log out of all devices" })
    )
    const dialog = await screen.findByRole("alertdialog", {
      name: "Log out of all devices?",
    })
    await user.click(
      within(dialog).getByRole("button", { name: "Log out everywhere" })
    )

    const button = await within(dialog).findByRole("button", {
      name: "Logging out…",
    })
    expect(button).toHaveAttribute("aria-disabled", "true")
    expect(button).toHaveFocus()
    await user.click(button)
    expect(
      fetchMock.mock.calls.filter(
        ([request]) =>
          new URL(request.url).pathname === "/api/v1/auth/logout-all"
      )
    ).toHaveLength(1)
    answer(new Response(null, { status: 204 }))
    await waitFor(() => expect(tokenStore.getToken()).toBeNull())
  })

  it("keeps the session when the question is cancelled", async () => {
    const { fetchMock } = stubSecurity()
    const region = await renderSecurity()
    const user = userEvent.setup()

    await user.click(
      within(region).getByRole("button", { name: "Log out of all devices" })
    )
    const dialog = await screen.findByRole("alertdialog")
    await user.click(
      within(dialog).getByRole("button", { name: "Stay logged in" })
    )

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    )
    expect(tokenStore.getToken()).toBe("tok")
    expect(
      fetchMock.mock.calls.some(
        ([request]) =>
          new URL(request.url).pathname === "/api/v1/auth/logout-all"
      )
    ).toBe(false)
  })

  it("says why logging out everywhere failed, and stays logged in", async () => {
    stubSecurity({
      [LOGOUT_ALL]: () =>
        apiError(500, "internal_error", "Internal server error"),
    })
    const region = await renderSecurity()
    const user = userEvent.setup()

    await user.click(
      within(region).getByRole("button", { name: "Log out of all devices" })
    )
    const dialog = await screen.findByRole("alertdialog")
    await user.click(
      within(dialog).getByRole("button", { name: "Log out everywhere" })
    )

    expect(
      await within(dialog).findByText("Internal server error")
    ).toBeVisible()
    expect(tokenStore.getToken()).toBe("tok")
  })
})
