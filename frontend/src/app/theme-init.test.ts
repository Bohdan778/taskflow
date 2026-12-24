import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import html from "../../index.html?raw"
import script from "../../public/theme-init.js?raw"
import {
  addTelegramWebview,
  launchHash,
  removeTelegramWebview,
} from "@/test/telegram"
import { resetMiniAppForTests, startMiniApp } from "@/lib/telegram/mini-app"

// public/theme-init.js sets the theme class before React loads, so a dark
// theme does not flash light on page load. It is a file, not an inline
// script, because the Content-Security-Policy forbids inline scripts (#235).
function runThemeScript() {
  new Function(script)()
}

function prefersDark(matches: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) => ({ matches, media: query }) as MediaQueryList
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  resetMiniAppForTests()
  removeTelegramWebview()
  window.history.replaceState(null, "", "/")
  document.documentElement.classList.remove("light", "dark")
})

describe("index.html", () => {
  it("loads the theme script before the app, and runs no inline script", () => {
    const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(scripts.map(([, attrs]) => attrs.trim())).toEqual([
      'src="/theme-init.js"',
      'type="module" src="/src/main.tsx"',
    ])
    expect(scripts.every(([, , body]) => body.trim() === "")).toBe(true)
    // A blocking script in <head>: it runs before the first paint.
    expect(html.indexOf('src="/theme-init.js"')).toBeLessThan(
      html.indexOf("</head>")
    )
  })
})

describe("theme script", () => {
  it("applies a stored dark theme", () => {
    prefersDark(false)
    localStorage.setItem("theme", "dark")

    runThemeScript()

    expect(document.documentElement).toHaveClass("dark")
  })

  it("follows the system setting when no theme is stored", () => {
    prefersDark(true)

    runThemeScript()

    expect(document.documentElement).toHaveClass("dark")
  })

  it("applies a stored light theme over a dark system setting", () => {
    prefersDark(true)
    localStorage.setItem("theme", "light")

    runThemeScript()

    expect(document.documentElement).toHaveClass("light")
    expect(document.documentElement).not.toHaveClass("dark")
  })

  it("falls back to the system setting when the browser blocks storage", () => {
    prefersDark(true)
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("The operation is insecure.", "SecurityError")
    })

    expect(runThemeScript).not.toThrow()
    expect(document.documentElement).toHaveClass("dark")
  })
})

describe("theme script inside Telegram (#204)", () => {
  const DARK = { bg_color: "#17212B" }

  beforeEach(() => {
    prefersDark(false)
    localStorage.setItem("theme", "light")
    addTelegramWebview()
  })

  it("takes Telegram's dark theme from the launch over a stored light one", () => {
    window.history.replaceState(null, "", `/${launchHash({ theme: DARK })}`)

    runThemeScript()

    expect(document.documentElement.className).toBe("dark")
  })

  it("takes Telegram's light theme over a stored dark one", () => {
    localStorage.setItem("theme", "dark")
    window.history.replaceState(
      null,
      "",
      `/${launchHash({ theme: { bg_color: "#ffffff" } })}`
    )

    runThemeScript()

    expect(document.documentElement.className).toBe("light")
  })

  it("takes the theme that startMiniApp saved, after a reload", () => {
    window.history.replaceState(null, "", `/${launchHash({ theme: DARK })}`)
    startMiniApp()
    resetMiniAppForTests()
    expect(window.location.hash).toBe("")

    runThemeScript()

    expect(document.documentElement.className).toBe("dark")
  })

  it.each([
    ["broken JSON in the launch", () => "#tgWebAppThemeParams=%7Bbg", null],
    ["broken escapes", () => "#tgWebAppThemeParams=%E0%A4%A", null],
    ["no background colour", () => launchHash({ theme: { a: "b" } }), null],
    [
      // As startMiniApp, which takes a launch as a whole.
      "a launch without a theme, over an earlier one with it",
      () => launchHash(),
      '{"theme":{"bg_color":"#17212b"}}',
    ],
    ["a broken saved launch", () => "", "{"],
    ["a saved launch without a theme", () => "", "{}"],
  ])("falls back to the stored theme: %s", (_, hash, saved) => {
    window.history.replaceState(null, "", `/${hash()}`)
    if (saved) sessionStorage.setItem("taskflow.telegramLaunch", saved)

    expect(runThemeScript).not.toThrow()
    expect(document.documentElement.className).toBe("light")
  })

  it("ignores Telegram's theme outside its webview", () => {
    removeTelegramWebview()
    window.history.replaceState(null, "", `/${launchHash({ theme: DARK })}`)

    runThemeScript()

    expect(document.documentElement.className).toBe("light")
  })
})
