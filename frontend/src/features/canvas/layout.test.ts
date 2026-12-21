import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import {
  layoutForWidth,
  useCanvasLayout,
  viewingKey,
} from "@/features/canvas/layout"
import { stubWindowWidth } from "@/test/window-width"

describe("layoutForWidth", () => {
  it("edits fully from 1024 px, with the panels over the canvas from 768 px", () => {
    expect(layoutForWidth(1440)).toBe("full")
    expect(layoutForWidth(1024)).toBe("full")
    expect(layoutForWidth(1023)).toBe("overlay")
    expect(layoutForWidth(768)).toBe("overlay")
    expect(layoutForWidth(767)).toBe("view")
    expect(layoutForWidth(360)).toBe("view")
  })
})

describe("useCanvasLayout", () => {
  let restore: (() => void) | undefined
  afterEach(() => restore?.())

  it("follows the window across 1024 and 768 px", () => {
    const width = stubWindowWidth(1280)
    restore = width.restore
    const { result } = renderHook(() => useCanvasLayout())
    expect(result.current).toBe("full")
    act(() => width.set(900))
    expect(result.current).toBe("overlay")
    act(() => width.set(390))
    expect(result.current).toBe("view")
    act(() => width.set(1024))
    expect(result.current).toBe("full")
  })
})

describe("viewingKey", () => {
  const key = (
    key: string,
    more: Partial<{
      code: string
      shiftKey: boolean
      ctrlKey: boolean
      metaKey: boolean
      altKey: boolean
    }> = {}
  ) => ({
    key,
    code: "",
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...more,
  })

  it("keeps zoom, fit, 100 % and Enter", () => {
    expect(viewingKey(key("+"))).toBe(true)
    expect(viewingKey(key("="))).toBe(true)
    expect(viewingKey(key("-"))).toBe(true)
    expect(viewingKey(key("", { code: "NumpadAdd" }))).toBe(true)
    expect(viewingKey(key("!", { code: "Digit1", shiftKey: true }))).toBe(true)
    expect(viewingKey(key(")", { code: "Digit0", shiftKey: true }))).toBe(true)
    expect(viewingKey(key("0", { ctrlKey: true }))).toBe(true)
    expect(viewingKey(key("Enter"))).toBe(true)
  })

  it("leaves out every key that edits", () => {
    for (const letter of ["v", "k", "n", "t", "s", "f", "p", "e", "c"]) {
      expect(viewingKey(key(letter))).toBe(false)
    }
    expect(viewingKey(key("Delete"))).toBe(false)
    expect(viewingKey(key("Backspace"))).toBe(false)
    expect(viewingKey(key("z", { ctrlKey: true }))).toBe(false)
    expect(viewingKey(key("d", { ctrlKey: true }))).toBe(false)
    expect(viewingKey(key("a", { metaKey: true }))).toBe(false)
    expect(viewingKey(key("]"))).toBe(false)
    expect(viewingKey(key("+", { altKey: true }))).toBe(false)
  })
})
