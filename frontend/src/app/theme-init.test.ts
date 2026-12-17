import { afterEach, describe, expect, it, vi } from "vitest"

import html from "../../index.html?raw"
import script from "../../public/theme-init.js?raw"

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
