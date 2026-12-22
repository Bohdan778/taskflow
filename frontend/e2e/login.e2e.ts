import { expect, test } from "@playwright/test"

import { API_URL } from "./env.ts"
import { readUser, snap } from "./helpers.ts"

test.describe("login", () => {
  // Logged out: a fresh browser, not the state auth.setup.ts saved.
  test.use({ storageState: { cookies: [], origins: [] } })

  test("logs in through the form and returns to the page asked for", async ({
    page,
  }, testInfo) => {
    const user = readUser()
    await page.goto("/tasks")
    // A protected page sends a guest to the login form.
    await expect(page).toHaveURL(/\/login/)
    await expect(
      page.getByRole("heading", { name: "Login", exact: true })
    ).toBeVisible()
    await snap(page, testInfo, "login")

    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill(user.password)
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(
      page.getByRole("heading", { name: "Tasks", exact: true })
    ).toBeVisible()
  })

  test("logging out ends the token on the server too", async ({ page }) => {
    const user = readUser()
    await page.goto("/login")
    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill(user.password)
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(
      page.getByRole("heading", { name: "Dashboard", exact: true })
    ).toBeVisible()
    // A string, as the e2e code has no DOM types: it runs in the page.
    const token = await page.evaluate<string | null>(
      'localStorage.getItem("taskflow.accessToken")'
    )
    expect(token).not.toBeNull()
    async function me() {
      const response = await fetch(`${API_URL}/api/v1/users/me`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      return response.status
    }
    expect(await me()).toBe(200)

    await page.getByRole("button", { name: /Account menu/ }).click()
    await page.getByRole("menuitem", { name: "Log out" }).click()

    await expect(
      page.getByRole("heading", { name: "Login", exact: true })
    ).toBeVisible()
    // A copy of the token left anywhere no longer works (#328).
    await expect.poll(me).toBe(401)
  })

  test("a wrong password shows an error and stays on the form", async ({
    page,
  }) => {
    const user = readUser()
    await page.goto("/login")
    await page.getByLabel("Email").fill(user.email)
    await page.getByLabel("Password", { exact: true }).fill("Wrong-password-1")
    await page.getByRole("button", { name: "Log in" }).click()
    await expect(page.getByText("Incorrect email or password.")).toBeVisible()
    await expect(page).toHaveURL(/\/login/)
  })
})
