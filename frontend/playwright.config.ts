import { defineConfig, devices } from "@playwright/test"

import { BASE_URL, STATE_FILE } from "./e2e/env.ts"

// An address without a port means the protocol's own.
const url = new URL(BASE_URL)
const PORT = url.port || (url.protocol === "https:" ? "443" : "80")

// Browser end-to-end tests (e2e/*.e2e.ts). They need the API running on
// E2E_API_URL (default http://127.0.0.1:8000) and a build of the frontend
// made with VITE_API_URL set to the same address; Playwright starts
// `vite preview` on E2E_BASE_URL itself. How to run them: README, "E2E".
// The file names end in .e2e.ts, not .test.ts, so Vitest never picks them up.
export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.e2e\.ts$/,
  outputDir: "./test-results",
  // The scenarios share one user and its data: one worker keeps them in order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // One retry in CI only to see whether a failure is flaky; the trace of the
  // first try is kept (see the job's artifacts). A test that passes only on
  // the retry still fails the job: a flaky test is worse than none.
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : "list",
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1440, height: 1000 },
    locale: "en-US",
    timezoneId: "UTC",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    // Registers a test user through the API and logs in through the form.
    { name: "setup", testMatch: /auth\.setup\.ts$/ },
    // The same scenarios once in each theme: the app follows the system
    // theme until the user picks one, so colorScheme decides it.
    {
      name: "light",
      dependencies: ["setup"],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 1000 },
        colorScheme: "light",
        storageState: STATE_FILE,
      },
    },
    {
      name: "dark",
      dependencies: ["setup"],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 1000 },
        colorScheme: "dark",
        storageState: STATE_FILE,
      },
    },
    // Canvas performance (#228): only with E2E_PERF=1 (CI runs it after the
    // scenarios), with a user and 1200 tasks of its own, so the other
    // scenarios never see them.
    ...(process.env.E2E_PERF
      ? [
          {
            name: "perf",
            testMatch: /.*\.perf\.ts$/,
            // A retry would seed everything again; the numbers of one run
            // are what the check is about.
            retries: 0,
            use: {
              ...devices["Desktop Chrome"],
              // A trace snapshots the whole page on every mouse action: with
              // 2000 items that took more than half of each frame (#228).
              trace: "off" as const,
              screenshot: "off" as const,
            },
          },
        ]
      : []),
  ],
  webServer: {
    command: `npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
