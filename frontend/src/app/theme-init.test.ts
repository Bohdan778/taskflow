import { afterEach, describe, expect, it, vi } from "vitest"

import html from "../../index.html?raw"

// The inline script in index.html sets the theme class before React loads,
// so a dark theme does not flash light on page load.
const inlineScript = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1]

function runInlineScript() {
  if (inlineScript === undefined) {
    throw new Error("index.html has no inline theme script")
  }
  new Function(inlineScript)()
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

describe("index.html theme script", () => {
  it("applies a stored dark theme", () => {
    prefersDark(false)
    localStorage.setItem("theme", "dark")

    runInlineScript()

    expect(document.documentElement).toHaveClass("dark")
  })

  it("follows the system setting when no theme is stored", () => {
    prefersDark(true)

    runInlineScript()

    expect(document.documentElement).toHaveClass("dark")
  })

  it("applies a stored light theme over a dark system setting", () => {
    prefersDark(true)
    localStorage.setItem("theme", "light")

    runInlineScript()

    expect(document.documentElement).toHaveClass("light")
    expect(document.documentElement).not.toHaveClass("dark")
  })

  it("falls back to the system setting when the browser blocks storage", () => {
    prefersDark(true)
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("The operation is insecure.", "SecurityError")
    })

    expect(runInlineScript).not.toThrow()
    expect(document.documentElement).toHaveClass("dark")
  })
})
