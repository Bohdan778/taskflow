import { resolve } from "node:path"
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
      // Lets tests import modules that read the API URL at import time.
      env: { VITE_API_URL: "http://api.test" },
    },
  }
})
