import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { kyivSettings } from "@/test/calendar"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
const CODES = [
  "abcde-fghjk",
  "mnpqr-stuvw",
  "xyz23-45678",
  "9abcd-efghj",
  "kmnpq-rstuv",
  "wxyz2-34567",
  "89abc-defgh",
  "jkmnp-qrstu",
  "vwxyz-23456",
  "789ab-cdefg",
]

const off = {
  available: true,
  enabled: false,
  enabled_at: null,
  backup_codes_left: 0,
  reminder: true,
}
const on = {
  available: true,
  enabled: true,
  enabled_at: "2026-12-23T10:00:00Z",
  backup_codes_left: 10,
  reminder: false,
}

function stub(status: object, extra: Record<string, Handler> = {}) {
  const sent: Record<string, unknown[]> = {}
  const record =
    (key: string, answer: Handler): Handler =>
    async (request) => {
      ;(sent[key] ??= []).push(await request.clone().json())
      return answer(request)
    }
  let current = status
  stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/users/me/settings": () => json(200, kyivSettings),
    "GET /api/v1/auth/sign-in-methods": () =>
      json(200, { password: true, google: null, passkeys: [] }),
    "GET /api/v1/auth/mfa": () => json(200, current),
    "POST /api/v1/auth/mfa/setup": record("setup", () =>
      json(200, {
        secret: SECRET,
        otpauth_uri: `otpauth://totp/TaskFlow:ann@example.com?secret=${SECRET}&issuer=TaskFlow`,
      })
    ),
    "POST /api/v1/auth/mfa/enable": record("enable", () => {
      current = on
      return json(200, { backup_codes: CODES })
    }),
    "POST /api/v1/auth/mfa/disable": record("disable", () => {
      current = off
      return new Response(null, { status: 204 })
    }),
    "POST /api/v1/auth/mfa/backup-codes": record("codes", () =>
      json(200, { backup_codes: CODES })
    ),
    ...extra,
  })
  return sent
}

async function renderCard() {
  renderApp("/settings", { token: "tok" })
  return screen.findByRole("region", { name: /Two-step login/ })
}

describe("TwoFactorCard (#210)", () => {
  it("turns two-step login on with the password, the QR code and a code", async () => {
    const sent = stub(off)
    const card = await renderCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole("button", { name: "Turn on" })
    )
    await user.type(within(card).getByLabelText("Your password"), "secret")
    await user.click(within(card).getByRole("button", { name: "Continue" }))

    expect(
      await within(card).findByRole("img", {
        name: "QR code for your authenticator app",
      })
    ).toBeInTheDocument()
    // The key in groups of four, for typing by hand.
    expect(
      within(card).getByText("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP")
    ).toBeInTheDocument()
    await user.type(within(card).getByLabelText("Code from the app"), "123456")
    await user.click(within(card).getByRole("button", { name: "Turn on" }))

    const list = await within(card).findByRole("list", {
      name: /Save these backup codes/,
    })
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual(CODES)
    await user.click(within(card).getByRole("button", { name: "I saved them" }))

    expect(
      await within(card).findByText(
        /On since \d{1,2} Dec 2026\. 10 backup codes left\./
      )
    ).toBeInTheDocument()
    expect(within(card).getByRole("status")).toHaveTextContent(
      "Two-step login is on."
    )
    expect(sent.setup).toEqual([{ password: "secret" }])
    expect(sent.enable).toEqual([{ code: "123456" }])
  })

  it("recommends it while it is off (#404)", async () => {
    stub(off)
    const card = await renderCard()
    expect(
      await within(card).findByText(/Recommended: with it on/)
    ).toBeInTheDocument()
  })

  it("does not recommend it once it is on (#404)", async () => {
    stub(on)
    const card = await renderCard()
    expect(
      await within(card).findByRole("button", { name: "Turn off" })
    ).toBeInTheDocument()
    expect(within(card).queryByText(/Recommended/)).toBeNull()
  })

  it("says so when the password is wrong", async () => {
    stub(off, {
      "POST /api/v1/auth/mfa/setup": () =>
        apiError(400, "wrong_password", "The password is incorrect"),
    })
    const card = await renderCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole("button", { name: "Turn on" })
    )
    await user.type(within(card).getByLabelText("Your password"), "wrong")
    await user.click(within(card).getByRole("button", { name: "Continue" }))

    expect(
      await within(card).findByText("This is not your password.")
    ).toBeInTheDocument()
  })

  it("says so when the app's code is wrong", async () => {
    stub(off, {
      "POST /api/v1/auth/mfa/enable": () =>
        apiError(400, "wrong_code", "The code is incorrect"),
    })
    const card = await renderCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole("button", { name: "Turn on" })
    )
    await user.type(within(card).getByLabelText("Your password"), "secret")
    await user.click(within(card).getByRole("button", { name: "Continue" }))
    await user.type(
      await within(card).findByLabelText("Code from the app"),
      "123456"
    )
    await user.click(within(card).getByRole("button", { name: "Turn on" }))

    expect(
      await within(card).findByText(
        "This code is incorrect. Check that the phone's clock is right."
      )
    ).toBeInTheDocument()
  })

  it("turns it off with a code instead of the password", async () => {
    const sent = stub(on)
    const card = await renderCard()
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole("button", { name: "Turn off" })
    )
    await user.click(
      within(card).getByRole("button", { name: "Use a code instead" })
    )
    await user.type(
      within(card).getByLabelText("Code from the app, or a backup code"),
      "abcde-fghjk"
    )
    await user.click(within(card).getByRole("button", { name: "Turn off" }))

    expect(
      await within(card).findByRole("button", { name: "Turn on" })
    ).toBeInTheDocument()
    expect(within(card).getByRole("status")).toHaveTextContent(
      "Two-step login is off."
    )
    expect(sent.disable).toEqual([{ code: "abcde-fghjk" }])
  })

  it("focuses Turn on once per arrival from the reminder (#404)", async () => {
    stub(off)
    renderApp("/settings#two-factor", { token: "tok" })
    const card = await screen.findByRole("region", { name: /Two-step login/ })
    const user = userEvent.setup()

    const turnOn = await within(card).findByRole("button", { name: "Turn on" })
    await waitFor(() => expect(turnOn).toHaveFocus())

    await user.click(turnOn)
    await user.type(within(card).getByLabelText("Your password"), "secret")
    await user.click(within(card).getByRole("button", { name: "Continue" }))
    await user.type(
      await within(card).findByLabelText("Code from the app"),
      "123456"
    )
    await user.click(within(card).getByRole("button", { name: "Turn on" }))
    await user.click(
      await within(card).findByRole("button", { name: "I saved them" })
    )
    await user.click(
      await within(card).findByRole("button", { name: "Turn off" })
    )
    await user.click(
      within(card).getByRole("button", { name: "Use a code instead" })
    )
    await user.type(
      within(card).getByLabelText("Code from the app, or a backup code"),
      "abcde-fghjk"
    )
    await user.click(within(card).getByRole("button", { name: "Turn off" }))

    // Off again in the same visit: focus stays where it was.
    expect(
      await within(card).findByRole("button", { name: "Turn on" })
    ).not.toHaveFocus()
    expect(within(card).getByRole("status")).toHaveTextContent(
      "Two-step login is off."
    )
  })

  it("makes new backup codes with the password", async () => {
    const sent = stub({ ...on, backup_codes_left: 2 })
    const card = await renderCard()
    const user = userEvent.setup()

    expect(
      await within(card).findByText(
        /2 backup codes left\. Make new ones before they run out\./
      )
    ).toBeInTheDocument()
    await user.click(
      within(card).getByRole("button", { name: "New backup codes" })
    )
    await user.type(within(card).getByLabelText("Your password"), "secret")
    await user.click(
      within(card).getByRole("button", { name: "Make new codes" })
    )

    expect(
      await within(card).findByRole("list", { name: /Save these backup codes/ })
    ).toBeInTheDocument()
    expect(sent.codes).toEqual([{ password: "secret" }])
  })

  it("asks a user without a password to set one first", async () => {
    stub(off, {
      "GET /api/v1/auth/sign-in-methods": () =>
        json(200, { password: false, google: null, passkeys: [] }),
    })
    const card = await renderCard()

    expect(
      await within(card).findByText(/set one under Sign-in methods first/)
    ).toBeInTheDocument()
    expect(within(card).queryByRole("button", { name: "Turn on" })).toBeNull()
  })

  it("lets a user with it on turn it off when the server lost its key", async () => {
    stub({ ...on, available: false })
    const card = await renderCard()

    expect(
      await within(card).findByRole("button", { name: "Turn off" })
    ).toBeInTheDocument()
    expect(
      within(card).queryByText(/needs CREDENTIALS_ENCRYPTION_KEY/)
    ).toBeNull()
  })

  it("says when the server cannot set it up", async () => {
    stub({ ...off, available: false })
    const card = await renderCard()

    expect(
      await within(card).findByText(/needs CREDENTIALS_ENCRYPTION_KEY/)
    ).toBeInTheDocument()
  })
})
