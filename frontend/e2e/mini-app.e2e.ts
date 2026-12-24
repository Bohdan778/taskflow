/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test"

import { api, snap, token, unique } from "./helpers.ts"

// The site as a Telegram Mini App (#204) on a phone: it signs in with the
// launch data, takes Telegram's theme, and fits a finger. CI has no bot, so
// the answer to the sign-in is the test's, with a real token in it; the
// server's own check of the data has tests in tests/test_telegram_login.py.

const TELEGRAM_THEMES = {
  light: { bg_color: "#ffffff", secondary_bg_color: "#efeff4" },
  dark: {
    bg_color: "#17212b",
    secondary_bg_color: "#232e3c",
    section_bg_color: "#17212b",
  },
}

/** The fragment Telegram adds to the address of a Mini App. */
function launch(theme: object) {
  const initData = new URLSearchParams({
    user: JSON.stringify({ id: 7, first_name: "Ann" }),
    auth_date: "1766500000",
    hash: "ab12",
  }).toString()
  return `#${new URLSearchParams({
    tgWebAppData: initData,
    tgWebAppVersion: "8.0",
    tgWebAppPlatform: "ios",
    tgWebAppThemeParams: JSON.stringify(theme),
  }).toString()}`
}

/**
 * The page's controls that a finger cannot hit within 44 by 44 px around
 * their middle, as "name WxH". What is under each point is what counts, so a
 * control may be drawn smaller than its hit area. Links in text are exempt, and
 * so are the drag handles, which are for the keyboard: a finger drags the card.
 */
function smallTargets(page: Page) {
  return page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      ':is(main, header) :is(button:not([data-task-handle]), select, input, a[class*="group/button"])'
    )
    const REACH = 21
    return [...controls].flatMap((control) => {
      if (!control.checkVisibility({ visibilityProperty: true })) return []
      control.scrollIntoView({ block: "center", inline: "center" })
      const box = control.getBoundingClientRect()
      if (box.width <= 1 || box.height <= 1) return []
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      const hit = [
        [0, -REACH],
        [0, REACH],
        [-REACH, 0],
        [REACH, 0],
      ].every(([dx, dy]) => {
        const under = document.elementFromPoint(x + dx, y + dy)
        const label = under?.closest("label")
        return (
          control.contains(under) ||
          (label instanceof HTMLLabelElement && label.control === control)
        )
      })
      if (hit) return []
      const name = control.getAttribute("aria-label") ?? control.textContent
      return [
        `${name?.trim() || control.tagName} ${Math.round(box.width)}x${Math.round(box.height)}`,
      ]
    })
  })
}

/** What sticks out of the screen where nothing scrolls sideways: cut off. */
function cutOff(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("main *")]
      .filter((element) => {
        const { left, right, width } = element.getBoundingClientRect()
        if (width <= 1 || (left >= 0 && right <= window.innerWidth + 1)) {
          return false
        }
        for (let up = element.parentElement; up; up = up.parentElement) {
          if (/auto|scroll/.test(getComputedStyle(up).overflowX)) return false
        }
        return true
      })
      .map((element) => `${element.tagName} ${element.textContent}`)
  )
}

test.describe("Mini App on a phone", () => {
  test.use({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 360, height: 640 },
    hasTouch: true,
    isMobile: true,
  })

  // Deleted even when the test fails: every scenario shares the test user.
  let made: string[] = []
  test.afterEach(async () => {
    const access = await token()
    for (const path of made) {
      await api(path, { method: "DELETE", token: access })
    }
    made = []
  })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window, { TelegramWebviewProxy: { postEvent() {} } })
    })
  })

  test("tells how to connect a Telegram that is not connected", async ({
    page,
  }, testInfo) => {
    await page.route("**/api/v1/auth/telegram", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback()
      await route.fulfill({
        status: 403,
        headers: { "Access-Control-Allow-Origin": "*" },
        json: {
          error: { code: "telegram_not_linked", message: "", details: null },
        },
      })
    })
    await page.setViewportSize({ width: 320, height: 568 })
    const theme = testInfo.project.name === "dark" ? "dark" : "light"
    await page.goto(`/${launch(TELEGRAM_THEMES[theme])}`)

    await expect(
      page.getByRole("heading", { name: "Connect Telegram to TaskFlow" })
    ).toBeVisible()
    expect(await cutOff(page)).toEqual([])
    expect(await smallTargets(page)).toEqual([])
    await snap(page, testInfo, "mini-app-connect")
  })

  test("signs in, follows Telegram's theme and fits a finger", async ({
    page,
  }, testInfo) => {
    const theme = testInfo.project.name === "dark" ? "dark" : "light"
    // The system says the opposite of Telegram: Telegram wins.
    await page.emulateMedia({
      colorScheme: theme === "dark" ? "light" : "dark",
    })
    const access = await token()
    const title = `Unbreakable${"x".repeat(40)}${Date.now().toString(36)}`
    const task = await api<{ id: number }>("/tasks", {
      token: access,
      body: { title },
    })
    made.push(`/tasks/${task.id}`)
    const habit = await api<{ id: number }>("/habits", {
      token: access,
      body: { name: unique("Phone habit", testInfo), frequency_type: "daily" },
    })
    made.push(`/habits/${habit.id}`)

    let signIns = 0
    await page.route("**/api/v1/auth/telegram", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback()
      signIns += 1
      const { init_data } = route.request().postDataJSON() as {
        init_data: string
      }
      expect(new URLSearchParams(init_data).get("hash")).toBe("ab12")
      await route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        json: { access_token: access, token_type: "bearer" },
      })
    })

    await page.goto(`/tasks${launch(TELEGRAM_THEMES[theme])}`)
    await expect(
      page.getByRole("heading", { level: 1, name: "Tasks" })
    ).toBeVisible()
    await expect(page).toHaveURL(/\/tasks$/)
    await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`))
    expect(signIns).toBe(1)

    for (const [path, name, ready] of [
      ["/tasks", "tasks", page.getByRole("link", { name: title })],
      [
        "/habits",
        "habits",
        page.getByRole("heading", { level: 1, name: "Habits" }),
      ],
      [
        "/",
        "dashboard",
        page.getByRole("heading", { level: 1, name: "Dashboard" }),
      ],
    ] as const) {
      // A reload: the launch is kept, and the session with it.
      await page.goto(path)
      await expect(ready).toBeVisible()
      await page.waitForLoadState("networkidle")
      for (const width of [320, 360]) {
        await page.setViewportSize({ width, height: 640 })
        await expect
          .soft(page.evaluate(() => document.documentElement.scrollWidth))
          .resolves.toBeLessThanOrEqual(width)
        expect.soft(await cutOff(page), `${path} at ${width}`).toEqual([])
        expect.soft(await smallTargets(page), `${path} at ${width}`).toEqual([])
      }
      await page.evaluate(() => window.scrollTo(0, 0))
      await snap(page, testInfo, `mini-app-${name}`)
    }
    expect(signIns).toBe(1)
  })
})
