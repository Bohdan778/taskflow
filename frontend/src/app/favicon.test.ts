import { describe, expect, it } from "vitest"

import favicon from "../../public/favicon.svg?raw"

describe("favicon.svg", () => {
  it("is well-formed XML, or the browser shows no icon at all", () => {
    // An XML comment may not contain "--" (e.g. a CSS variable name).
    const svg = new DOMParser().parseFromString(favicon, "image/svg+xml")
    expect(svg.querySelector("parsererror")).toBeNull()
    expect(svg.documentElement.nodeName).toBe("svg")
  })
})
