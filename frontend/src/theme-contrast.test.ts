import { describe, expect, it } from "vitest"

import { contrast, over, parseOklch, themeVars } from "@/test/css-colors"

// WCAG 1.4.11: the edge that shows where a field is needs 3:1 against the
// surface around it (#282). Fields sit on cards and on the page background.

describe.each([":root", ".dark"])("field borders in %s", (selector) => {
  const vars = themeVars(selector)

  it.each(["card", "background"])("stand out 3:1 from the %s", (surface) => {
    const behind = parseOklch(vars[surface])
    const border = over(parseOklch(vars.input), behind)
    expect(contrast(border, behind)).toBeGreaterThanOrEqual(3)
  })
})
