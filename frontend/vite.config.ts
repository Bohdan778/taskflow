import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { loadEnv } from "vite"
import { defineConfig } from "vitest/config"

import { parseApiUrl } from "./src/lib/env.ts"

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // A build with a missing or malformed API URL would ship an app that cannot
  // reach the backend; parseApiUrl throws with the reason.
  if (command === "build") {
    parseApiUrl(loadEnv(mode, import.meta.dirname, "VITE_").VITE_API_URL)
  }

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": resolve(import.meta.dirname, "./src"),
      },
    },
    test: {
      environment: "jsdom",
      setupFiles: "./src/test/setup.ts",
      // Every test file still gets a fresh jsdom and module graph, but in a
      // VM context of a reused worker instead of a new process: the whole run
      // takes about a third less on Windows (measurements in #115).
      // A test that fails only here may compare an error or buffer from a
      // Node built-in with `instanceof` (another realm): check it with
      // `--pool=forks`. If memory grows over long runs, see vmMemoryLimit.
      pool: "vmThreads",
      // Lets tests import modules that read the API URL at import time.
      env: { VITE_API_URL: "http://api.test" },
      // One spelling of the Windows drive letter in the workers, so a run
      // started from "c:\…" loads Vitest once (see vitest.drive-letter.ts).
      // `--execArgv` on the command line replaces this list: add
      // `--import ./vitest.drive-letter-hook.ts` to it as well.
      // With vmThreads, Vitest loads test modules itself and the run passes
      // even without the hook (checked for #115); the hook is for a run with
      // another pool, such as `--pool=forks`, where it is still needed.
      execArgv:
        process.platform === "win32"
          ? [
              "--import",
              pathToFileURL(
                resolve(import.meta.dirname, "vitest.drive-letter-hook.ts")
              ).href,
            ]
          : [],
    },
  }
})
