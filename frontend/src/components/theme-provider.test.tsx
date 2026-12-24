import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ThemeProvider, useTheme } from "@/components/theme-provider"
import { resetMiniAppForTests, startMiniApp } from "@/lib/telegram/mini-app"
import {
  addTelegramWebview,
  launchHash,
  removeTelegramWebview,
} from "@/test/telegram"

function ThemeProbe() {
  const { theme, setTheme, fromTelegram } = useTheme()
  return (
    <>
      <p data-testid="theme">{theme}</p>
      <p data-testid="from-telegram">{String(fromTelegram)}</p>
      <button onClick={() => setTheme("dark")}>Dark</button>
    </>
  )
}

function blockStorage() {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("The operation is insecure.", "SecurityError")
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  resetMiniAppForTests()
  removeTelegramWebview()
  document.documentElement.classList.remove("light", "dark")
})

describe("ThemeProvider", () => {
  it("does not switch the theme when the user presses d", () => {
    localStorage.setItem("theme", "light")
    render(
      <ThemeProvider>
        <button>Delete</button>
      </ThemeProvider>
    )

    fireEvent.keyDown(screen.getByRole("button", { name: "Delete" }), {
      key: "d",
    })

    expect(document.documentElement).toHaveClass("light")
    expect(localStorage.getItem("theme")).toBe("light")
  })

  it("resets to the default theme when another tab clears storage", () => {
    localStorage.setItem("theme", "dark")
    render(
      <ThemeProvider defaultTheme="light">
        <ThemeProbe />
      </ThemeProvider>
    )

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: null, storageArea: localStorage })
      )
    })

    expect(screen.getByTestId("theme")).toHaveTextContent("light")
  })

  it("renders with the default theme when the browser blocks storage", () => {
    blockStorage()

    render(
      <ThemeProvider defaultTheme="light">
        <ThemeProbe />
      </ThemeProvider>
    )

    expect(screen.getByTestId("theme")).toHaveTextContent("light")
  })

  it("still changes the theme when the browser blocks storage", () => {
    render(
      <ThemeProvider defaultTheme="light">
        <ThemeProbe />
      </ThemeProvider>
    )
    blockStorage()

    act(() => screen.getByRole("button", { name: "Dark" }).click())

    expect(screen.getByTestId("theme")).toHaveTextContent("dark")
    expect(document.documentElement).toHaveClass("dark")
  })
})

describe("ThemeProvider inside Telegram (#204)", () => {
  const DARK = { bg_color: "#17212b", secondary_bg_color: "#232e3c" }
  const LIGHT = { bg_color: "#ffffff", secondary_bg_color: "#efeff4" }
  const surface = (name: string) =>
    document.documentElement.style.getPropertyValue(name)

  function openInTelegram(theme: Record<string, string>) {
    addTelegramWebview()
    window.history.replaceState(null, "", `/${launchHash({ theme })}`)
    startMiniApp()
    return render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    )
  }

  function change(theme: Record<string, string>) {
    act(() =>
      window.TelegramGameProxy!.receiveEvent("theme_changed", {
        theme_params: theme,
      })
    )
  }

  it("follows Telegram, and leaves the site's own theme alone", () => {
    localStorage.setItem("theme", "light")

    openInTelegram(DARK)

    expect(document.documentElement).toHaveClass("dark")
    expect(document.documentElement).not.toHaveClass("light")
    expect(screen.getByTestId("theme")).toHaveTextContent("dark")
    expect(screen.getByTestId("from-telegram")).toHaveTextContent("true")
    expect(surface("--background")).toBe("#232e3c")
    expect(surface("--card")).toBe("#17212b")

    change(LIGHT)

    expect(document.documentElement).toHaveClass("light")
    expect(document.documentElement).not.toHaveClass("dark")
    expect(surface("--background")).toBe("#efeff4")
    expect(localStorage.getItem("theme")).toBe("light")
  })

  it("goes back to our backgrounds when Telegram's would be unreadable", () => {
    const { unmount } = openInTelegram(DARK)

    change({ bg_color: "#777777" })

    expect(surface("--background")).toBe("")
    expect(surface("--card")).toBe("")

    change(DARK)
    expect(surface("--card")).toBe("#17212b")
    unmount()
    expect(surface("--card")).toBe("")
  })

  it("uses the site's own theme when Telegram names no background", () => {
    localStorage.setItem("theme", "dark")

    openInTelegram({ text_color: "#000000" })

    expect(document.documentElement).toHaveClass("dark")
    expect(screen.getByTestId("from-telegram")).toHaveTextContent("false")
  })
})
