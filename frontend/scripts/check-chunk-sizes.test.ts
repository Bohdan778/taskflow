import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { oversizedChunks } from "./check-chunk-sizes.ts"

let dir: string

function assets(files: Record<string, number>) {
  dir = mkdtempSync(join(tmpdir(), "chunks-"))
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(join(dir, name), "x".repeat(bytes))
  }
  return dir
}

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe("oversizedChunks", () => {
  it("lists the JavaScript chunks over the limit, largest first", () => {
    const found = oversizedChunks(
      assets({
        "index-a.js": 400_000,
        "providers-b.js": 1_134_670,
        "analytics-c.js": 510_000,
      }),
      500
    )

    expect(found).toEqual([
      { file: "providers-b.js", kB: 1134.67 },
      { file: "analytics-c.js", kB: 510 },
    ])
  })

  it("lets a chunk of exactly the limit through, as Vite's warning does", () => {
    const found = oversizedChunks(assets({ "index-a.js": 500_000 }), 500)

    expect(found).toEqual([])
  })

  it("ignores files that are not JavaScript (styles, fonts)", () => {
    const found = oversizedChunks(
      assets({ "index-a.css": 900_000, "font.woff2": 900_000 }),
      500
    )

    expect(found).toEqual([])
  })
})
