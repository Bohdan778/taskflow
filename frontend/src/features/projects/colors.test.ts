import { describe, expect, it } from "vitest"

import { colorName, PROJECT_COLORS } from "@/features/projects/colors"

describe("colorName", () => {
  it("names a palette color", () => {
    expect(colorName("#22c55e")).toBe("Green")
  })

  it("names a palette color written in capitals", () => {
    expect(colorName("#22C55E")).toBe("Green")
  })

  it("says No color for none", () => {
    expect(colorName(null)).toBe("No color")
  })

  it("calls any other color Custom", () => {
    expect(colorName("#123456")).toBe("Custom")
    expect(colorName("tomato")).toBe("Custom")
  })
})

describe("PROJECT_COLORS", () => {
  it("has eight named colors in hex", () => {
    expect(PROJECT_COLORS.map((color) => color.name)).toEqual([
      "Blue",
      "Green",
      "Amber",
      "Red",
      "Violet",
      "Pink",
      "Teal",
      "Slate",
    ])
    for (const { value } of PROJECT_COLORS) {
      expect(value).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})
