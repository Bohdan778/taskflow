import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"

import { expect, test as setup } from "@playwright/test"

import { AUTH_DIR, STATE_FILE, USER_FILE } from "./env.ts"
import { api, type TestUser } from "./helpers.ts"

// A new user for each run, with a random password: the tests only ever use
// the throwaway database they run against, never a real account.
setup("register a test user and log in", async ({ page }) => {
  const user: TestUser = {
    email: `e2e-${randomUUID()}@example.com`,
    password: `E2e-${randomUUID()}`,
  }
  await api("/auth/register", { body: user })
  mkdirSync(AUTH_DIR, { recursive: true })
  writeFileSync(USER_FILE, JSON.stringify(user))

  await page.goto("/login")
  await page.getByLabel("Email").fill(user.email)
  await page.getByLabel("Password", { exact: true }).fill(user.password)
  await page.getByRole("button", { name: "Log in" }).click()
  await expect(
    page.getByRole("heading", { name: "Dashboard", exact: true })
  ).toBeVisible()

  // The tokens live in localStorage, which storageState keeps.
  await page.context().storageState({ path: STATE_FILE })
})
