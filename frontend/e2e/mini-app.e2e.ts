/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from "@playwright/test"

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
function smallTargets(page: Page, within = ":is(main, header)") {
  return page.evaluate((scope) => {
    const controls = document.querySelectorAll<HTMLElement>(
      `${scope} :is(button:not([data-task-handle]), select, input, a[class*="group/button"])`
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
  }, within)
}

/** What sticks out of the screen where nothing scrolls sideways: cut off. */
function cutOff(page: Page, within = "main") {
  return page.evaluate(
    (scope) =>
      [...document.querySelectorAll<HTMLElement>(`${scope} *`)]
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
        .map((element) => `${element.tagName} ${element.textContent}`),
    within
  )
}

/** The text of a window that its close button lies over. */
function underClose(dialog: Locator) {
  return dialog.evaluate((element) => {
    const close = [...element.querySelectorAll("button")].find(
      (button) =>
        (button.getAttribute("aria-label") ?? button.textContent) === "Close"
    )
    if (!close) return []
    const box = close.getBoundingClientRect()
    const covered: string[] = []
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      const text = texts.currentNode
      if (close.contains(text) || !text.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(text)
      const over = [...range.getClientRects()].some(
        (line) =>
          line.left < box.right &&
          line.right > box.left &&
          line.top < box.bottom &&
          line.bottom > box.top
      )
      if (over) covered.push(text.textContent)
    }
    return covered
  })
}

/** An open window fits a finger on a phone, held upright and sideways. */
async function fitsFinger(
  page: Page,
  role: "dialog" | "alertdialog",
  name: string
) {
  const dialog = page.getByRole(role)
  const scope = `[role="${role}"]`
  await expect(dialog).toBeVisible()
  for (const [width, height] of [
    [320, 640],
    [360, 640],
    [800, 280],
  ]) {
    await page.setViewportSize({ width, height })
    const at = `${name} at ${width}x${height}`
    // Retried: the window may still be growing in.
    await expect
      .soft(async () => {
        expect(await smallTargets(page, scope), at).toEqual([])
      })
      .toPass({ timeout: 3_000 })
    expect.soft(await cutOff(page, scope), at).toEqual([])
    expect.soft(await underClose(dialog), `${at}: under Close`).toEqual([])
    // What scrolls down must not scroll sideways too.
    const sideways = await dialog.evaluate((element) =>
      [element, ...element.querySelectorAll<HTMLElement>("*")]
        .filter(
          (box) =>
            /auto|scroll/.test(getComputedStyle(box).overflowX) &&
            box.scrollWidth > box.clientWidth
        )
        .map((box) => `${box.tagName} ${box.scrollWidth}>${box.clientWidth}`)
    )
    expect.soft(sideways, `${at}: scrolls sideways`).toEqual([])
  }
  await page.setViewportSize({ width: 360, height: 640 })
}

/** How much of a field's scrolling box is on the screen, in px. */
function scrollRoom(field: Locator) {
  return field.evaluate((element) => {
    let box = element.parentElement
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) {
      box = box.parentElement
    }
    const { top, bottom } = (
      box ?? document.documentElement
    ).getBoundingClientRect()
    return Math.min(bottom, window.innerHeight) - Math.max(top, 0)
  })
}

/** Answers the Mini App's sign-in with a real token. */
async function answerSignIn(
  page: Page,
  access: string,
  onSignIn: (initData: string) => void = () => {}
) {
  await page.route("**/api/v1/auth/telegram", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback()
    const { init_data } = route.request().postDataJSON() as {
      init_data: string
    }
    onSignIn(init_data)
    await route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { access_token: access, token_type: "bearer" },
    })
  })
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
    await answerSignIn(page, access, (initData) => {
      signIns += 1
      expect(new URLSearchParams(initData).get("hash")).toBe("ab12")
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

  test("the task forms fit a finger (#416)", async ({ page }, testInfo) => {
    // A control broken everywhere is retried in each window at each size: the
    // names must come before the time is up.
    test.slow()
    const theme = testInfo.project.name === "dark" ? "dark" : "light"
    const access = await token()
    const title = unique("Phone form", testInfo)
    const task = await api<{ id: number }>("/tasks", {
      token: access,
      body: { title, due_at: "2030-01-02T10:00:00Z", estimated_duration: 90 },
    })
    made.push(`/tasks/${task.id}`)
    await answerSignIn(page, access)
    const dialog = page.getByRole("dialog")
    const confirm = page.getByRole("alertdialog")

    // A task's details, with a file: its row has buttons of its own.
    await page.goto(`/tasks/${task.id}${launch(TELEGRAM_THEMES[theme])}`)
    await expect(dialog.getByLabel("Title")).toHaveValue(title)
    await dialog.locator('input[type="file"]').setInputFiles({
      name: `${"a-long-name-".repeat(5)}.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from("hello"),
    })
    const deleteFile = dialog.getByRole("button", { name: /^Delete "/ })
    await expect(deleteFile).toBeVisible()
    await fitsFinger(page, "dialog", "task details")
    await snap(page, testInfo, "mini-app-task-details")
    // Sideways, its header and footer must not leave the fields a slit.
    await page.setViewportSize({ width: 800, height: 280 })
    expect(await scrollRoom(dialog.getByLabel("Title"))).toBeGreaterThan(200)
    await snap(page, testInfo, "mini-app-task-details-sideways")
    await page.setViewportSize({ width: 360, height: 640 })

    await deleteFile.click()
    await fitsFinger(page, "alertdialog", "delete a file")
    await confirm.getByRole("button", { name: "Keep it" }).click()
    await expect(confirm).toBeHidden()

    await dialog.getByRole("button", { name: "Delete task" }).click()
    await fitsFinger(page, "alertdialog", "delete a task")
    await confirm.getByRole("button", { name: "Keep task" }).click()
    await expect(confirm).toBeHidden()

    await dialog.getByLabel("Title").fill(`${title} edited`)
    await dialog.getByRole("button", { name: "Close" }).click()
    await fitsFinger(page, "alertdialog", "discard changes")
    await confirm.getByRole("button", { name: "Discard" }).click()
    await expect(dialog).toBeHidden()

    // A new task, from the top bar.
    await page.getByRole("button", { name: "New task" }).click()
    // Create waits for a title; until then no tap reaches it.
    await dialog.getByLabel("Title").fill(title)
    await fitsFinger(page, "dialog", "new task")
    await snap(page, testInfo, "mini-app-new-task")
    await dialog.getByRole("button", { name: "Cancel" }).click()
  })

  test("the habit forms fit a finger (#416)", async ({ page }, testInfo) => {
    const theme = testInfo.project.name === "dark" ? "dark" : "light"
    const access = await token()
    const habit = await api<{ id: number; name: string }>("/habits", {
      token: access,
      body: { name: unique("Form habit", testInfo), frequency_type: "daily" },
    })
    made.push(`/habits/${habit.id}`)
    await answerSignIn(page, access)
    const dialog = page.getByRole("dialog")
    const confirm = page.getByRole("alertdialog")

    await page.goto(`/habits${launch(TELEGRAM_THEMES[theme])}`)
    await page
      .getByRole("button", { name: `Actions for ${habit.name}` })
      .click()
    await page.getByRole("menuitem", { name: "Delete" }).click()
    await fitsFinger(page, "alertdialog", "delete a habit")
    await confirm.getByRole("button", { name: "Keep habit" }).click()
    await expect(confirm).toBeHidden()

    // A habit on set days: the days are buttons too.
    await page.getByRole("button", { name: "New habit" }).first().click()
    await dialog.getByLabel("How often").selectOption("weekdays")
    await expect(dialog.getByRole("button", { name: "Monday" })).toBeVisible()
    await fitsFinger(page, "dialog", "new habit")
    await snap(page, testInfo, "mini-app-new-habit")
    // The hidden radio button under a colour still takes the tap.
    await dialog.getByTitle("None").first().scrollIntoViewIfNeeded()
    await dialog.getByTitle("Teal").tap()
    await expect(dialog.getByRole("radio", { name: "Teal" })).toBeChecked()
  })

  test("a task's details over the canvas fit a finger (#416)", async ({
    page,
  }, testInfo) => {
    const theme = testInfo.project.name === "dark" ? "dark" : "light"
    const access = await token()
    const title = unique("Over canvas", testInfo)
    const task = await api<{ id: number }>("/tasks", {
      token: access,
      body: { title },
    })
    made.push(`/tasks/${task.id}`)
    const canvas = await api<{ id: number }>("/canvases", {
      token: access,
      body: { name: unique("Phone canvas", testInfo) },
    })
    made.push(`/canvases/${canvas.id}`)
    await answerSignIn(page, access)
    await page.goto(`/canvas/${canvas.id}${launch(TELEGRAM_THEMES[theme])}`)
    await expect(page.getByText(/^This canvas is empty\./)).toBeVisible()
    // The canvas itself has no 44 px controls: they would crowd its toolbar.
    // The details, over it, are outside <main>.
    const grown = page.locator("main .touch-targets, main.touch-targets")
    await expect(grown).toHaveCount(0)

    await page.goto(`/canvas/${canvas.id}/tasks/${task.id}`)
    const dialog = page.getByRole("dialog")
    // The form, not the skeleton it may open with: that has only Close.
    await expect(dialog.getByLabel("Title")).toHaveValue(title)
    await fitsFinger(page, "dialog", "details over the canvas")
    await snap(page, testInfo, "mini-app-canvas-details")
    await dialog.getByRole("button", { name: "Close" }).click()
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/canvas/${canvas.id}$`))
    await expect(grown).toHaveCount(0)
  })
})
