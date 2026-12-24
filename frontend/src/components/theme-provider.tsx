import * as React from "react"

import { telegramTheme } from "@/lib/telegram/mini-app"
import { telegramScheme, telegramSurfaces } from "@/lib/telegram/theme"

type Theme = "dark" | "light" | "system"
type ResolvedTheme = "dark" | "light"

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  storageKey?: string
  disableTransitionOnChange?: boolean
}

type ThemeProviderState = {
  /** The theme in use: inside Telegram its own, otherwise the chosen one. */
  theme: Theme
  setTheme: (theme: Theme) => void
  /** Telegram sets the theme (#204), so there is nothing to choose. */
  fromTelegram: boolean
}

const COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)"
const THEME_VALUES: Theme[] = ["dark", "light", "system"]

const ThemeProviderContext = React.createContext<
  ThemeProviderState | undefined
>(undefined)

function isTheme(value: string | null): value is Theme {
  if (value === null) {
    return false
  }

  return THEME_VALUES.includes(value as Theme)
}

function getSystemTheme(): ResolvedTheme {
  if (window.matchMedia(COLOR_SCHEME_QUERY).matches) {
    return "dark"
  }

  return "light"
}

function disableTransitionsTemporarily() {
  const style = document.createElement("style")
  style.appendChild(
    document.createTextNode(
      "*,*::before,*::after{-webkit-transition:none!important;transition:none!important}"
    )
  )
  document.head.appendChild(style)

  return () => {
    // getComputedStyle alone returns a live object without recalculating
    // styles; reading a property forces the no-transition rule to apply now.
    void window.getComputedStyle(document.body).opacity
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        style.remove()
      })
    })
  }
}

// Reading window.localStorage throws a SecurityError when the browser blocks
// storage (e.g. "Block all cookies" in Chrome), so every access goes through
// these helpers and falls back to the default theme.
function getStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readStoredTheme(storageKey: string): Theme | null {
  try {
    const storedTheme = getStorage()?.getItem(storageKey) ?? null
    return isTheme(storedTheme) ? storedTheme : null
  } catch {
    return null
  }
}

function storeTheme(storageKey: string, theme: Theme) {
  try {
    getStorage()?.setItem(storageKey, theme)
  } catch {
    // Storage is blocked or full: the theme still applies for this visit.
  }
}

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = "theme",
  disableTransitionOnChange = true,
  ...props
}: ThemeProviderProps) {
  const [chosenTheme, setThemeState] = React.useState<Theme>(
    () => readStoredTheme(storageKey) ?? defaultTheme
  )
  const telegram = React.useSyncExternalStore(
    telegramTheme.subscribe,
    telegramTheme.get
  )
  const telegramChoice = telegram && telegramScheme(telegram)
  const theme = telegramChoice ?? chosenTheme

  const setTheme = React.useCallback(
    (nextTheme: Theme) => {
      storeTheme(storageKey, nextTheme)
      setThemeState(nextTheme)
    },
    [storageKey]
  )

  const applyTheme = React.useCallback(
    (nextTheme: Theme) => {
      const root = document.documentElement
      const resolvedTheme =
        nextTheme === "system" ? getSystemTheme() : nextTheme
      const restoreTransitions = disableTransitionOnChange
        ? disableTransitionsTemporarily()
        : null

      root.classList.remove("light", "dark")
      root.classList.add(resolvedTheme)

      if (restoreTransitions) {
        restoreTransitions()
      }
    },
    [disableTransitionOnChange]
  )

  React.useEffect(() => {
    applyTheme(theme)

    if (theme !== "system") {
      return undefined
    }

    const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY)
    const handleChange = () => {
      applyTheme("system")
    }

    mediaQuery.addEventListener("change", handleChange)

    return () => {
      mediaQuery.removeEventListener("change", handleChange)
    }
  }, [theme, applyTheme])

  React.useEffect(() => {
    if (telegram === null) return undefined
    const { style } = document.documentElement
    const surfaces = Object.entries(telegramSurfaces(telegram))
    surfaces.forEach(([name, color]) => style.setProperty(name, color))

    return () => {
      surfaces.forEach(([name]) => style.removeProperty(name))
    }
  }, [telegram])

  React.useEffect(() => {
    const handleStorageChange = (event: StorageEvent) => {
      if (event.storageArea === null || event.storageArea !== getStorage()) {
        return
      }

      // key is null when another tab calls localStorage.clear().
      if (event.key !== null && event.key !== storageKey) {
        return
      }

      if (event.key !== null && isTheme(event.newValue)) {
        setThemeState(event.newValue)
        return
      }

      setThemeState(defaultTheme)
    }

    window.addEventListener("storage", handleStorageChange)

    return () => {
      window.removeEventListener("storage", handleStorageChange)
    }
  }, [defaultTheme, storageKey])

  const value = React.useMemo(
    () => ({
      theme,
      setTheme,
      fromTelegram: telegramChoice !== null,
    }),
    [theme, setTheme, telegramChoice]
  )

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}

export const useTheme = () => {
  const context = React.useContext(ThemeProviderContext)

  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider")
  }

  return context
}
