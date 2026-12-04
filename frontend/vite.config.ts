import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { loadEnv } from "vite"
import { defineConfig } from "vitest/config"

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // A build without the API URL would ship an app that cannot reach the backend.
  const env = loadEnv(mode, import.meta.dirname, "VITE_")
  if (command === "build" && !env.VITE_API_URL?.trim()) {
    throw new Error(
      "VITE_API_URL is not set. Set it in frontend/.env or the build environment."
    )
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
