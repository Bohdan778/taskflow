// Loaded with `--import` into every Vitest worker on Windows (see
// `test.execArgv` in vite.config.ts).
//
// A Windows process can start in "c:\…" rather than "C:\…": cmd.exe and
// VS Code do that, and so does Git Bash until its first `cd`. Vitest then
// loads its own runner from "file:///c:/…", while the test files'
// `import "vitest"`, resolved by Vite, points at "file:///C:/…". Node caches
// modules by URL, so it loads Vitest twice, and every test file fails with
// "Vitest failed to find the current suite" (#102, #104,
// https://github.com/vitest-dev/vitest/issues/11872). Spelling every drive
// letter the same way leaves one copy, however Vitest was started.
import { registerHooks } from "node:module"

export function upperDriveLetter(url: string): string {
  return url.replace(
    /^(file:\/\/\/)([a-z]):/,
    (_, scheme: string, drive: string) => `${scheme}${drive.toUpperCase()}:`
  )
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    return { ...resolved, url: upperDriveLetter(resolved.url) }
  },
})
