import { randomUUID } from "node:crypto"

import { expect, test, type CDPSession, type Page } from "@playwright/test"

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

type Authenticator = { cdp: CDPSession; id: string }

/** A virtual authenticator on the page's current renderer, as a phone's or
 * password manager's: it answers at once, the user verified. */
async function addAuthenticator(page: Page): Promise<Authenticator> {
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
  return { cdp, id: authenticatorId }
}

/** The one passkey the authenticator holds, with its private key. */
async function onlyPasskey(authenticator: Authenticator) {
  const { credentials } = await authenticator.cdp.send(
    "WebAuthn.getCredentials",
    { authenticatorId: authenticator.id }
  )
  expect(credentials).toHaveLength(1)
  return credentials[0]
}

/** The same authenticator if it is still there, or a new one holding the
 * same passkey. */
async function keepAuthenticator(
  page: Page,
  authenticator: Authenticator,
  passkey: Awaited<ReturnType<typeof onlyPasskey>>
): Promise<Authenticator> {
  try {
    await authenticator.cdp.send("WebAuthn.getCredentials", {
      authenticatorId: authenticator.id,
    })
    return authenticator
  } catch {
    const fresh = await addAuthenticator(page)
    await fresh.cdp.send("WebAuthn.addCredential", {
      authenticatorId: fresh.id,
      credential: passkey,
    })
    return fresh
  }
}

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
    await page.goto(`${PASSKEY_URL}/login`)
    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill(user.password)
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()

    await page.goto(`${PASSKEY_URL}/settings`)
    let authenticator = await addAuthenticator(page)
    const card = page.getByRole("region", { name: "Sign-in methods" })
    await card.getByLabel("Name (optional)").fill("Virtual key")
    await card.getByRole("button", { name: "Add a passkey" }).click()
    await expect(
      card.getByText("Virtual key added. You can sign in with it now.")
    ).toBeVisible()
    await expect(
      card.getByRole("list", { name: "Your passkeys" }).getByText("Virtual key")
    ).toBeVisible()
    // Read at once: the virtual environment does not outlive some of the
    // page's changes (a screenshot, a navigation), so the passkey is kept
    // here, as the user's password manager would keep it.
    const passkey = await onlyPasskey(authenticator)
    expect(passkey.isResidentCredential).toBe(true)
    await snap(page, testInfo, "settings-passkeys")

    await page.getByRole("button", { name: /Account menu/ }).click()
    await page.getByRole("menuitem", { name: "Log out" }).click()
    await expect(
      page.getByRole("heading", { name: "Login", exact: true })
    ).toBeVisible()
    await snap(page, testInfo, "login-passkey")

    // The page's renderer can change with a navigation, and the virtual
    // authenticator goes with the old one: the same passkey on a new one
    // then stands for the user's password manager.
    authenticator = await keepAuthenticator(page, authenticator, passkey)
    console.log(`webauthn authenticator ${authenticator.id} before the sign-in`)

    // No email and no password: the browser finds the account's passkey.
    await page.getByRole("button", { name: "Sign in with a passkey" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()
  })
})
