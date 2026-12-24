import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { api, snap } from "./helpers.ts"

// The reminder to turn on two-step login (#404): a new user sees it on the
// Dashboard; Not now closes it on the server, so it stays closed after a
// reload, while Settings keeps its hint. A user of its own, so closing it
// does not touch the shared test user.

test.describe("reminder to turn on two-step login", () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test("shows on the Dashboard and stays closed after Not now", async ({
    page,
  }, testInfo) => {
    const user = {
      email: `e2e-mfa-reminder-${randomUUID()}@example.com`,
      password: `E2e-${randomUUID()}`,
    }
    await api("/auth/register", { body: user })
    await page.goto("/login")
    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill(user.password)
    await page.getByRole("button", { name: "Log in" }).click()

    const reminder = page.getByRole("region", {
      name: "Protect your account with two-step login",
    })
    await expect(reminder).toBeVisible()
    await snap(page, testInfo, "dashboard-mfa-reminder")

    await reminder.getByRole("link", { name: "Turn on in Settings" }).click()
    const card = page.getByRole("region", { name: /Two-step login/ })
    await expect(card.getByRole("button", { name: "Turn on" })).toBeFocused()
    await expect(card.getByText(/Recommended: with it on/)).toBeVisible()
    await snap(page, testInfo, "settings-mfa-hint")

    await page.goto("/")
    await reminder.getByRole("button", { name: "Not now" }).click()
    await expect(reminder).toBeHidden()
    // The server, not this tab's cache, keeps it closed. Read through the
    // API: a response of the page can lose its body to the reload.
    const { access_token } = await api<{ access_token: string }>(
      "/auth/login",
      { body: user }
    )
    const server = await api<{ reminder: boolean }>("/auth/mfa", {
      token: access_token,
    })
    expect(server.reminder).toBe(false)
    // Past the refetch that Not now started, then the reload's own answer.
    await page.waitForLoadState("networkidle")
    const status = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/v1/auth/mfa"
    )
    await page.reload()
    await status
    await expect(
      page.getByRole("heading", { name: "Today", exact: true })
    ).toBeVisible()
    await expect(reminder).toBeHidden()
  })
})
