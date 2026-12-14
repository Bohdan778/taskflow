/// <reference types="node" />
import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

// Read from disk: Vitest turns CSS imports, `?raw` ones too, into "".
const css = readFileSync(`${import.meta.dirname}/index.css`, "utf8")

// WCAG 1.4.11: the edge that shows where a field is needs 3:1 against the
// surface around it (#282). Fields sit on cards and on the page background.

type Rgba = { r: number; g: number; b: number; a: number }

function themeVars(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  const body = css.slice(start, css.indexOf("}", start))
  const vars: Record<string, string> = {}
  for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    vars[name] = value.trim()
  }
  return vars
}

// oklch() to sRGB channels in 0..1, per CSS Color 4.
function parseOklch(value: string): Rgba {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+)%)?\)$/.exec(
    value
  )
  if (!match) throw new Error(`Not an oklch() colour: ${value}`)
  const [l, c, h] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const a = match[4] === undefined ? 1 : Number(match[4]) / 100
  const rad = (h * Math.PI) / 180
  const A = c * Math.cos(rad)
  const B = c * Math.sin(rad)
  const l_ = (l + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m_ = (l - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s_ = (l - 0.0894841775 * A - 1.291485548 * B) ** 3
  const linear = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ].map((v) => Math.min(1, Math.max(0, v)))
  const [r, g, b] = linear.map((v) =>
    v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055
  )
  return { r, g, b, a }
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const mix = (t: number, u: number) => top.a * t + (1 - top.a) * u
  return {
    r: mix(top.r, bottom.r),
    g: mix(top.g, bottom.g),
    b: mix(top.b, bottom.b),
    a: 1,
  }
}

function luminance({ r, g, b }: Rgba): number {
  const lin = (v: number) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe.each([":root", ".dark"])("field borders in %s", (selector) => {
  const vars = themeVars(selector)

  it.each(["card", "background"])("stand out 3:1 from the %s", (surface) => {
    const behind = parseOklch(vars[surface])
    const border = over(parseOklch(vars.input), behind)
    expect(contrast(border, behind)).toBeGreaterThanOrEqual(3)
  })
})
