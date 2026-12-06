// A Windows process can start in "c:\…" rather than "C:\…": cmd.exe after
// `cd /d c:\…`, and processes an editor such as VS Code starts there, Git Bash
// included until its first `cd`. Vitest then loads its own runner from
// "file:///c:/…", while `import "vitest"` in setup and test files, resolved by
// Vite, points at "file:///C:/…". Node caches modules by URL, so it loads
// Vitest twice, and every test file fails with "Vitest failed to find the
// current suite" (#102, #104, https://github.com/vitest-dev/vitest/issues/11872).
// Spelling every drive letter the same way leaves one copy, however Vitest was
// started: see vitest.drive-letter-hook.ts, which applies this to every module
// Node loads.
//
// A workaround: once a Vitest release fixes #11872, remove both files, their
// test, `test.execArgv` in vite.config.ts, .github/workflows/windows.yml,
// which runs that test on Windows (it would fail with no test file to run),
// and the paragraph on that workflow in README.md (## CI).

export function upperDriveLetter(url: string): string {
  return url.replace(
    /^(file:\/\/\/)([a-z]):/,
    (_, scheme: string, drive: string) => `${scheme}${drive.toUpperCase()}:`
  )
}
