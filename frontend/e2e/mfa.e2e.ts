import { createHmac, randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { api, snap } from "./helpers.ts"

// Two-step login (#210) from end to end: the user turns it on in Settings
// with the key the page shows, as an authenticator app would read it from
// the QR code, and logs in again with a code. The codes are made here with
// RFC 6238, the app's algorithm.

function base32(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
  let bits = ""
  for (const char of text.replace(/[\s=]/g, "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0")
  }
  const bytes = bits.match(/.{8}/g) ?? []
  return Buffer.from(bytes.map((byte) => parseInt(byte, 2)))
}

/** The 6-digit code of the time step `steps` after now. */
function code(key: string, steps = 0): string {
  const step = Math.floor(Date.now() / 1000 / 30) + steps
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const digest = createHmac("sha1", base32(key)).update(counter).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const number = digest.readUInt32BE(offset) & 0x7fffffff
  return String(number % 1_000_000).padStart(6, "0")
}

test.describe("two-step login", () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test("a user turns it on in Settings and logs in with a code", async ({
    page,
  }, testInfo) => {
    const user = {
      email: `e2e-mfa-${randomUUID()}@example.com`,
      password: `E2e-${randomUUID()}`,
    }
    await api("/auth/register", { body: user })
    await page.goto("/login")
    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill(user.password)
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()

    await page.goto("/settings")
    const card = page.getByRole("region", { name: /Two-step login/ })
    await card.getByRole("button", { name: "Turn on" }).click()
    await card.getByLabel("Your password", { exact: true }).fill(user.password)
    await card.getByRole("button", { name: "Continue" }).click()
    await expect(
      card.getByRole("img", { name: "QR code for your authenticator app" })
    ).toBeVisible()
    const key = (await card.locator("code").textContent()) ?? ""
    await snap(page, testInfo, "settings-two-factor-setup")
    await card.getByLabel("Code from the app").fill(code(key))
    await card.getByRole("button", { name: "Turn on" }).click()
    const codes = card.getByRole("list", { name: /Save these backup codes/ })
    await expect(codes.getByRole("listitem")).toHaveCount(10)
    await snap(page, testInfo, "settings-two-factor-codes")
    await card.getByRole("button", { name: "I saved them" }).click()
    await expect(card.getByText(/10 backup codes left/)).toBeVisible()

    await page.getByRole("button", { name: /Account menu/ }).click()
    await page.getByRole("menuitem", { name: "Log out" }).click()
    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill(user.password)
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(
      page.getByRole("heading", { name: "Two-step login", exact: true })
    ).toBeVisible()
    await snap(page, testInfo, "login-two-factor")
    // The step after the one that turned it on: a code works once.
    await page.getByLabel("Code from your authenticator app").fill(code(key, 1))
    await page.getByRole("button", { name: "Verify" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()
  })
})
