import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { loadEnv } from "vite"
import { defineConfig } from "vitest/config"

import { parseApiUrl } from "./src/lib/env.ts"

// The calendar formats times in the zone from the user's settings (Europe/Kyiv
// in tests), never in the machine's. To make an accidental use of local time
// (getDate, getHours, toLocaleString without timeZone) fail on any machine,
// the tests run in a zone that is neither Kyiv nor UTC (where developers and
// CI run): Pacific/Kiritimati, UTC+14, the furthest ahead. It is 12 h from
// Kyiv and 14 h from UTC, so the hours always differ and the date often does.
// Daylight saving time does not exist there, so the offset is the same all year.
// It is set here, when the config loads, and not in `test.env`: the workers
// are threads of this process and read its TZ, while `test.env` is applied
// to them only after they start. Only under Vitest (it sets VITEST before it
// loads the config): `vite dev` and `vite build` keep the machine's zone, or
// their log lines would be stamped in it. Checked by src/test/timezone.test.ts.
if (process.env.VITEST) {
  process.env.TZ = "Pacific/Kiritimati"
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // A build with a missing or malformed API URL would ship an app that cannot
  // reach the backend; parseApiUrl throws with the reason.
  if (command === "build") {
    parseApiUrl(loadEnv(mode, import.meta.dirname, "VITE_").VITE_API_URL)
  }

  return {
    plugins: [react(), tailwindcss()],
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                // The password strength meter's dictionaries (#207), about
                // 2 MB, which each language package bundles into one chunk:
                // a chunk per dictionary keeps every one under the 500 kB
                // that check:chunks allows. They load in parallel, only
                // where a new password is typed.
                debugName: "zxcvbn-dictionaries",
                name: (id) => {
                  const match =
                    /@zxcvbn-ts[\\/](language-\w+)[\\/]dist[\\/](\w+)\.json/.exec(
                      id
                    )
                  return match ? `zxcvbn-${match[1]}-${match[2]}` : null
                },
              },
            ],
          },
        },
      },
    },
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
