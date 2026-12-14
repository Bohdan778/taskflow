import { describe, expect, it } from "vitest"

import favicon from "../../public/favicon.svg?raw"

describe("favicon.svg", () => {
  it("is well-formed XML, or the browser shows no icon at all", () => {
    // An XML comment may not contain "--" (e.g. a CSS variable name).
    const svg = new DOMParser().parseFromString(favicon, "image/svg+xml")
    expect(svg.querySelector("parsererror")).toBeNull()
    expect(svg.documentElement.nodeName).toBe("svg")
  })

  it("has the sidebar logo's teal tile and check in each browser theme", () => {
    // primary and primary-foreground of src/index.css (#0f766e, white in
    // light; #2dd4bf, #042f2e in dark), as on the sidebar logo.
    const [light, dark] = favicon.split("@media (prefers-color-scheme: dark)")
    expect(light).toMatch(/\.tile \{ fill: #0f766e \}/)
    expect(light).toMatch(/\.icon \{ stroke: #ffffff \}/)
    expect(dark).toMatch(/\.tile \{ fill: #2dd4bf \}/)
    expect(dark).toMatch(/\.icon \{ stroke: #042f2e \}/)
  })
})
