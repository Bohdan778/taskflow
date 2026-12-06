import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { upperDriveLetter } from "./vitest.drive-letter.ts"

const { registerHooks } = vi.hoisted(() => ({ registerHooks: vi.fn() }))
vi.mock("node:module", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:module")>()),
  registerHooks,
}))

describe("upperDriveLetter", () => {
  it("can be imported without registering the hook", async () => {
    vi.resetModules()
    await import("./vitest.drive-letter.ts")

    expect(registerHooks).not.toHaveBeenCalled()
  })

  it("spells a lower-case drive letter in upper case", () => {
    expect(
      upperDriveLetter("file:///c:/project/node_modules/vitest/dist/index.js")
    ).toBe("file:///C:/project/node_modules/vitest/dist/index.js")
  })

  it("leaves other URLs as they are", () => {
    for (const url of [
      "file:///C:/project/src/main.ts",
      "file:///home/project/src/main.ts",
      "node:path",
      "data:text/javascript,export default 1",
    ]) {
      expect(upperDriveLetter(url)).toBe(url)
    }
  })
})

const lowerDrive = (path: string) =>
  path.replace(/^[A-Z]:/, (drive) => drive.toLowerCase())

// #104: Vitest started from a lower-case drive ("c:\…") loaded its runner from
// "c:" while Vite resolved `import "vitest"` in setup and test files to "C:",
// so two copies of Vitest were loaded and every file failed with "Vitest
// failed to find the current suite". Started here without npm, as
// `npx vitest` or an editor extension would.
describe.skipIf(process.platform !== "win32")(
  "Vitest started from a lower-case drive letter",
  () => {
    it("runs the tests", () => {
      const vitestDir = dirname(
        createRequire(import.meta.url).resolve("vitest/package.json")
      )
      // This process's environment, without the variables Vitest sets for
      // its own run (VITEST*, TEST) and without NODE_OPTIONS.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !/^(VITEST|TEST$|NODE_OPTIONS$)/.test(name)
        )
      )
      const run = spawnSync(
        process.execPath,
        [
          lowerDrive(join(vitestDir, "vitest.mjs")),
          "run",
          "src/lib/env.test.ts",
          // In the config's vmThreads pool Vitest loads test modules itself,
          // and this run passes even without the hook (#115). Forks is the
          // pool the hook is for, so only a run there shows it still works.
          "--pool=forks",
        ],
        {
          cwd: lowerDrive(import.meta.dirname),
          env,
          encoding: "utf8",
          // spawnSync blocks this worker, so Vitest's own timeout cannot stop
          // a hung run; this one kills it, and the status check below fails.
          timeout: 110_000,
        }
      )
      const output = `${run.stdout}${run.stderr}`

      expect(output).not.toContain("failed to find the current suite")
      expect(run.status, output).toBe(0)
    }, 120_000)
  }
)
