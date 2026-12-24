import { describe, expect, it } from "vitest"

import {
  OUR_COLORS,
  telegramScheme,
  telegramSurfaces,
} from "@/lib/telegram/theme"
import { parseOklch, themeVars } from "@/test/css-colors"

describe("telegramScheme", () => {
  it.each([
    ["#ffffff", "light"],
    ["#797979", "light"], // 121
    ["#777777", "dark"], // 119
    ["#17212b", "dark"],
    ["#000000", "dark"],
    // By eye, not by the average: green is bright, blue is not.
    ["#00ff00", "light"],
    ["#0000ff", "dark"],
  ])("%s is %s", (color, scheme) => {
    expect(telegramScheme({ bg_color: color })).toBe(scheme)
  })

  it("is unknown without a background", () => {
    expect(telegramScheme({ text_color: "#000000" })).toBeNull()
  })
})

describe("telegramSurfaces", () => {
  it.each([
    [
      "iOS, light",
      { bg_color: "#ffffff", secondary_bg_color: "#efeff4" },
      "#efeff4",
      "#ffffff",
    ],
    [
      "Desktop, dark",
      {
        bg_color: "#17212b",
        secondary_bg_color: "#232e3c",
        section_bg_color: "#17212b",
      },
      "#232e3c",
      "#17212b",
    ],
    [
      "sections of their own colour",
      {
        bg_color: "#000000",
        secondary_bg_color: "#0a0a0a",
        section_bg_color: "#1c1c1d",
      },
      "#0a0a0a",
      "#1c1c1d",
    ],
    ["one colour only", { bg_color: "#ffffff" }, "#ffffff", "#ffffff"],
  ])("%s", (_, params, page, card) => {
    expect(telegramSurfaces(params)).toMatchObject({
      "--background": page,
      "--card": card,
      "--popover": card,
      "--sidebar": card,
    })
  })

  it("darkens the red for a light page, where ours is 4.2:1", () => {
    const light = { bg_color: "#ffffff", secondary_bg_color: "#efeff4" }
    expect(telegramSurfaces(light)["--destructive"]).toBe("#b91c1c")
    // Dark pages keep ours: 5:1 and more.
    expect(telegramSurfaces({ bg_color: "#17212b" })).not.toHaveProperty(
      "--destructive"
    )
  })

  it.each([
    ["a middle grey", { bg_color: "#777777" }],
    [
      "one unreadable surface of two",
      { bg_color: "#ffffff", secondary_bg_color: "#8899aa" },
    ],
    ["no background", { text_color: "#000000" }],
  ])("keeps ours: %s", (_, params) => {
    expect(telegramSurfaces(params)).toEqual({})
  })
})

it.each([
  ["light", ":root"],
  ["dark", ".dark"],
] as const)("the %s colours are the ones in index.css", (scheme, selector) => {
  const vars = themeVars(selector)

  const names = ["foreground", "muted-foreground", "primary"]
  names.forEach((name, i) => {
    const { r, g, b } = parseOklch(vars[name])
    // oklch() in the file is rounded: allow a step of a channel.
    ;[r, g, b].forEach((value, at) => {
      const ours = OUR_COLORS[scheme][i].slice(1 + at * 2, 3 + at * 2)
      expect(Math.abs(value * 255 - parseInt(ours, 16))).toBeLessThan(1.5)
    })
  })
  expect(OUR_COLORS[scheme]).toHaveLength(names.length)
})
