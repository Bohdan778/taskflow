import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ThemeProvider, useTheme } from "@/components/theme-provider"

function ThemeProbe() {
  const { theme, setTheme } = useTheme()
  return (
    <>
      <p data-testid="theme">{theme}</p>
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
