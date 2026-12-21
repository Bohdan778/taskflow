import { afterEach, describe, expect, it, vi } from "vitest"

import {
  motionDuration,
  readViewport,
  storeViewport,
} from "@/features/canvas/viewport"

afterEach(() => localStorage.clear())

describe("viewport", () => {
  it("remembers each canvas's view on its own", () => {
    storeViewport(3, { x: 10, y: -20, zoom: 1.5 })
    expect(readViewport(3)).toEqual({ x: 10, y: -20, zoom: 1.5 })
    expect(readViewport(4)).toBeNull()
  })

  it("ignores what it cannot read", () => {
    localStorage.setItem("taskflow.canvas-viewport.3", "{oops")
    expect(readViewport(3)).toBeNull()
    localStorage.setItem(
      "taskflow.canvas-viewport.3",
      '{"x":1,"y":"2","zoom":1}'
    )
    expect(readViewport(3)).toBeNull()
  })

  it("keeps the zoom within 10–400 %", () => {
    localStorage.setItem(
      "taskflow.canvas-viewport.3",
      JSON.stringify({ x: 0, y: 0, zoom: 9 })
    )
    expect(readViewport(3)?.zoom).toBe(4)
  })
})

describe("motionDuration", () => {
  afterEach(() => vi.unstubAllGlobals())

  const prefers = (reduce: boolean) =>
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: reduce && query === "(prefers-reduced-motion: reduce)",
        }) as MediaQueryList
    )

  it("keeps the animation by default", () => {
    prefers(false)
    expect(motionDuration(300)).toBe(300)
  })

  it("drops it when the system asks for reduced motion", () => {
    prefers(true)
    expect(motionDuration(300)).toBe(0)
  })
})
