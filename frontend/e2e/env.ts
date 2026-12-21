import { resolve } from "node:path"

/** Where `vite preview` serves the built frontend. */
export const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:4173"

/** The API the build talks to (its VITE_API_URL), without /api/v1. */
export const API_URL = process.env.E2E_API_URL ?? "http://127.0.0.1:8000"

/**
 * The test user and the browser's logged-in state, written by auth.setup.ts
 * for each run. Only a throwaway user of the test database: the folder is in
 * .gitignore and never uploaded.
 */
export const AUTH_DIR = resolve(import.meta.dirname, ".auth")
export const USER_FILE = resolve(AUTH_DIR, "user.json")
export const STATE_FILE = resolve(AUTH_DIR, "state.json")

/** Screenshots for looking at a change, one folder per theme (CI artifact). */
export const SCREENSHOT_DIR = resolve(import.meta.dirname, "../e2e-screenshots")
