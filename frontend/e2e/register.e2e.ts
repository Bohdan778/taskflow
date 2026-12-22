import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { snap } from "./helpers.ts"

// Registration with the password rules of #207: the strength meter and the
// rules as the password is typed, a common password the server refuses
// beside the field, and a repeat that must match before anything is sent.
test.describe("register", () => {
  // Logged out: a fresh browser, not the state auth.setup.ts saved.
  test.use({ storageState: { cookies: [], origins: [] } })

  test("rates the password, refuses a common one and checks the repeat", async ({
    page,
  }, testInfo) => {
    const email = `e2e-register-${randomUUID()}@example.com`
    await page.goto("/register")
    await expect(
      page.getByRole("heading", { name: "Register", exact: true })
    ).toBeVisible()
    await expect(page.getByText("8 to 128 characters")).toBeVisible()

    const password = page.getByLabel("Password", { exact: true })
    const repeat = page.getByLabel("Repeat password")
    // The line under the meter: the level (announced) and the tip.
    const strength = page.locator("p").filter({ hasText: /^Strength:/ })
    await page.getByLabel("Email").fill(email)

    // A common password: the meter says so in words, as it is typed.
    await password.fill("12345678")
    await expect(strength).toContainText("Strength: Very weak.")
    await expect(strength).toContainText("heavily used password")
    await snap(page, testInfo, "register-weak")

    // The browser lets it through (8 characters), the server does not.
    await repeat.fill("12345678")
    await page.getByRole("button", { name: "Create account" }).click()
    await expect(page.getByText("This password is too common.")).toBeVisible()
    await expect(password).toHaveAttribute("aria-invalid", "true")
    await expect(page).toHaveURL(/\/register/)

    // A passphrase: strong, but the repeat differs and nothing is sent.
    const phrase = `violet tram ladder ${randomUUID().slice(0, 4)}`
    await password.fill(phrase)
    await expect(strength).toContainText("Strength: Strong.")
    await repeat.fill(`${phrase}x`)
    await page.getByRole("button", { name: "Create account" }).click()
    await expect(page.getByText("The passwords differ.")).toBeVisible()
    await snap(page, testInfo, "register-strong-mismatch")

    await repeat.fill(phrase)
    await page.getByRole("button", { name: "Create account" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()
  })
})
