import "@testing-library/jest-dom/vitest"
import { cleanup } from "@testing-library/react"
import { MotionGlobalConfig } from "motion/react"
import { afterEach, vi } from "vitest"

import { tokenStore } from "@/lib/auth/token-store"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  // The app's session is a module singleton: start every test logged out.
  tokenStore.clearToken("logout")
})

// Motion's animations finish at once: a closed panel leaves the DOM without
// waiting for its exit (jsdom has no animation timeline anyway).
MotionGlobalConfig.skipAnimations = true

// Testing Library sets this in a global beforeAll, which needs vitest globals;
// without it, React warns on every act() call in tests that render by hand.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// jsdom has no matchMedia; ThemeProvider uses it for prefers-color-scheme.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList
}
