// Loaded with `--import` into every Vitest worker on Windows (see
// `test.execArgv` in vite.config.ts): every module URL Node resolves gets an
// upper-case drive letter. Why: vitest.drive-letter.ts.
import { registerHooks } from "node:module"

import { upperDriveLetter } from "./vitest.drive-letter.ts"

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    return { ...resolved, url: upperDriveLetter(resolved.url) }
  },
})
