import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { expect, type Page, type TestInfo } from "@playwright/test"

import { API_URL, SCREENSHOT_DIR, USER_FILE } from "./env.ts"

export type TestUser = { email: string; password: string }

export function readUser(): TestUser {
  return JSON.parse(readFileSync(USER_FILE, "utf8")) as TestUser
}

/** A name no other run or theme uses, so scenarios never see each other's data. */
export function unique(prefix: string, testInfo: TestInfo): string {
  return `${prefix} ${testInfo.project.name} ${Date.now().toString(36)}`
}

/** A JSON request to the API, failing the test on any status but 2xx. */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {}
): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST")
  const response = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`${method} ${path}: ${response.status} ${text}`)
  }
  return (text ? JSON.parse(text) : undefined) as T
}

/** An access token of the test user, for preparing data through the API. */
export async function token(): Promise<string> {
  const login = await api<{ access_token: string }>("/auth/login", {
    body: readUser(),
  })
  return login.access_token
}

/**
 * Saves a screenshot of the whole page as e2e-screenshots/<theme>/<name>.png
 * after checking that the page really is in that theme.
 */
export async function snap(page: Page, testInfo: TestInfo, name: string) {
  const theme = testInfo.project.name
  if (theme === "light" || theme === "dark") {
    await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`))
  }
  await page.screenshot({
    path: resolve(SCREENSHOT_DIR, theme, `${name}.png`),
    fullPage: true,
    animations: "disabled",
  })
  await logShot(page, `${theme}/${name}`)
}

/**
 * With E2E_PRINT_SHOTS set (CI does), also prints the visible part of the
 * page to the log as a small JPEG in base64, on a line of its own:
 * `SHOT <name> <base64>`. The artifact's storage is out of reach for some
 * who read the run (a reviewer's sandbox, for one), the job's log is not.
 * Decode a line with `base64 -d > <name>.jpg`.
 */
export async function logShot(page: Page, name: string) {
  if (!process.env.E2E_PRINT_SHOTS) return
  const cdp = await page.context().newCDPSession(page)
  try {
    const size = page.viewportSize() ?? { width: 1440, height: 1000 }
    const { data } = await cdp.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 50,
      clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 0.5 },
    })
    console.log(`SHOT ${name.replace(/\s+/g, "-")} ${data}`)
  } finally {
    await cdp.detach()
  }
}
