import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { api, snap } from "./helpers.ts"

// Passkeys (#211) from end to end in Chromium, with its virtual
// authenticator in place of a phone or password manager. Browsers allow
// passkeys only on https and on localhost, not on 127.0.0.1, so these open
// the frontend at E2E_PASSKEY_URL (the same server as localhost), whose
// origin the API takes as WEBAUTHN_ORIGIN (CI sets both, README "E2E").
const PASSKEY_URL = process.env.E2E_PASSKEY_URL

// The full Chromium in its new headless mode: the headless shell the other
// scenarios run in refuses a passkey found without an email (CI installs
// both). Top level, as a channel needs a worker of its own.
test.use({ channel: "chromium" })

test.describe("passkeys", () => {
  test.skip(!PASSKEY_URL, "needs E2E_PASSKEY_URL and the API's WEBAUTHN_ORIGIN")
  test.use({ storageState: { cookies: [], origins: [] } })

  test("a user adds a passkey in Settings and signs in with it", async ({
    page,
  }, testInfo) => {
    const user = {
      email: `e2e-passkey-${randomUUID()}@example.com`,
      password: `E2e-${randomUUID()}`,
    }
    await api("/auth/register", { body: user })
    // What the browser answered each passkey request, in the step's log: a
    // refusal is swallowed by the page as a closed dialog.
    page.on("console", (message) => {
      if (message.text().startsWith("webauthn")) console.log(message.text())
    })
    // The email field's offer needs the browser's autofill list, which a
    // test cannot pick from: this scenario takes the button, with the offer
    // off so that no request of it is pending (vitest covers the offer).
    await page.addInitScript(`
      PublicKeyCredential.isConditionalMediationAvailable = async () => false
      const get = navigator.credentials.get.bind(navigator.credentials)
      navigator.credentials.get = (options) => {
        const mediation = options && options.mediation
        console.log("webauthn get " + mediation)
        return get(options).then(
          (credential) => {
            console.log("webauthn get " + mediation + " -> credential")
            return credential
          },
          (error) => {
            console.log("webauthn get " + mediation + " -> " + error.name + ": " + error.message)
            throw error
          }
        )
      }
    `)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("WebAuthn.enable")
    const { authenticatorId } = await cdp.send(
      "WebAuthn.addVirtualAuthenticator",
      {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      }
    )

    await page.goto(`${PASSKEY_URL}/login`)
    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill(user.password)
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()

    await page.goto(`${PASSKEY_URL}/settings`)
    const card = page.getByRole("region", { name: "Sign-in methods" })
    await card.getByLabel("Name (optional)").fill("Virtual key")
    await card.getByRole("button", { name: "Add a passkey" }).click()
    await expect(
      card.getByText("Virtual key added. You can sign in with it now.")
    ).toBeVisible()
    await expect(
      card.getByRole("list", { name: "Your passkeys" }).getByText("Virtual key")
    ).toBeVisible()
    await snap(page, testInfo, "settings-passkeys")

    await page.getByRole("button", { name: /Account menu/ }).click()
    await page.getByRole("menuitem", { name: "Log out" }).click()
    await expect(
      page.getByRole("heading", { name: "Login", exact: true })
    ).toBeVisible()
    await snap(page, testInfo, "login-passkey")

    const { credentials } = await cdp.send("WebAuthn.getCredentials", {
      authenticatorId,
    })
    console.log(
      `webauthn authenticator holds ${credentials.length} passkey(s), resident: ${credentials.map((c) => c.isResidentCredential).join(",")}`
    )
    expect(credentials).toHaveLength(1)

    // No email and no password: the browser finds the account's passkey.
    await page.getByRole("button", { name: "Sign in with a passkey" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()
  })
})
