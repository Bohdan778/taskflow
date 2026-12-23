import { randomUUID } from "node:crypto"

import { expect, test, type Page } from "@playwright/test"

import { api, snap } from "./helpers.ts"
import { linkIn, MAIL_DIR, mailsSoFar, waitForMail } from "./mail.ts"

// The emails of #208 from end to end: the worker sends them through
// scripts/mail_sink.py, and the scenarios open their links. Only where the
// API sends emails (CI sets E2E_MAIL_DIR and SMTP_*, README "E2E").
test.describe("emails", () => {
  test.skip(!MAIL_DIR, "needs E2E_MAIL_DIR and an API that sends emails")
  // A fresh browser and a user of each scenario's own.
  test.use({ storageState: { cookies: [], origins: [] } })
  // Each email takes up to the worker's dispatch interval (15 s).
  test.setTimeout(120_000)

  async function newUser() {
    const user = {
      email: `e2e-mail-${randomUUID()}@example.com`,
      password: `E2e-${randomUUID()}`,
    }
    await api("/auth/register", { body: user })
    return user
  }

  async function logIn(page: Page, email: string, password: string) {
    await page.goto("/login")
    await page.getByLabel("Email").fill(email)
    await page.getByLabel("Password", { exact: true }).fill(password)
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()
  }

  test("a new user confirms the address from the email", async ({
    page,
  }, testInfo) => {
    const user = await newUser()
    const first = await waitForMail(
      user.email,
      "Confirm your email for TaskFlow"
    )
    await logIn(page, user.email, user.password)

    const banner = page.getByRole("region", { name: "Confirm your email" })
    await expect(banner).toContainText(user.email)
    await snap(page, testInfo, "verify-banner")

    // Send again: a new link, which replaces the first one.
    const seen = mailsSoFar()
    await banner.getByRole("button", { name: "Send again" }).click()
    await expect(banner).toContainText("Sent.")
    const second = await waitForMail(
      user.email,
      "Confirm your email for TaskFlow",
      seen
    )

    await page.goto(linkIn(first).url)
    await expect(
      page.getByText(/This link is invalid or has expired/)
    ).toBeVisible()

    await page.goto(linkIn(second).url)
    await expect(
      page.getByText("Your email is confirmed. Thank you!")
    ).toBeVisible()
    // The used token leaves the address bar.
    expect(new URL(page.url()).hash).toBe("")
    await snap(page, testInfo, "verify-done")
    await page.getByRole("link", { name: "Go to TaskFlow" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()
    await expect(banner).toHaveCount(0)
  })

  test("a forgotten password is reset from the email", async ({
    page,
  }, testInfo) => {
    const user = await newUser()
    // Only a confirmed address gets a reset link.
    const confirm = await waitForMail(
      user.email,
      "Confirm your email for TaskFlow"
    )
    await api("/auth/verify-email", { body: { token: linkIn(confirm).token } })

    await page.goto("/login")
    await page.getByLabel("Email").fill(user.email)
    await page.getByRole("link", { name: "Forgot password?" }).click()
    await expect(page.getByLabel("Email")).toHaveValue(user.email)
    await snap(page, testInfo, "forgot-password")
    const seen = mailsSoFar()
    await page.getByRole("button", { name: "Send link" }).click()
    await expect(
      page.getByRole("heading", { name: "Check your email" })
    ).toBeVisible()
    await snap(page, testInfo, "forgot-password-sent")

    const mail = await waitForMail(
      user.email,
      "Reset your TaskFlow password",
      seen
    )
    await page.goto(linkIn(mail).url)
    const phrase = `quiet harbor lantern ${randomUUID().slice(0, 4)}`
    await page.getByLabel("New password", { exact: true }).fill(phrase)
    await page.getByLabel("Repeat new password").fill(phrase)
    await snap(page, testInfo, "reset-password")
    await page.getByRole("button", { name: "Set password" }).click()

    await expect(
      page.getByText(/Your password was changed, and every device/)
    ).toBeVisible()
    await logIn(page, user.email, phrase)
    // The owner hears of the change.
    await waitForMail(user.email, "Your TaskFlow password was changed", seen)
  })
})
