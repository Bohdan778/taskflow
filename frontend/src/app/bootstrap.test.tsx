import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { bootstrap } from "@/app/bootstrap"

/**
 * The first import of the app pulls in every route; in a full parallel run it
 * takes several seconds, near the 5 s per-test limit. Inside a test it ran in
 * act(), and a timeout left that act() open: React flushes renders only when
 * the outermost act() ends, so the next test rendered nothing and failed too.
 * Importing here, with its own limit, takes the slow import out of act() and
 * keeps the tests at the default limit, so a render that hangs still fails
 * fast. A timeout inside act() would still break the tests after it, so the
 * test that renders the app runs last.
 */
beforeAll(async () => {
  await import("@/app/providers")
}, 15_000)

let container: HTMLDivElement
let unmount = () => {}

async function start(
  rawApiUrl: string | undefined,
  loadApp?: Parameters<typeof bootstrap>[2]
) {
  container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  unmount = () => act(() => root.unmount())
  await act(() => bootstrap(root, rawApiUrl, loadApp))
}

afterEach(() => {
  unmount()
  container.remove()
})

describe("bootstrap", () => {
  it("shows a configuration error instead of a blank page when VITE_API_URL is missing", async () => {
    await start(undefined)

    expect(container).toHaveTextContent("VITE_API_URL is not set")
  })

  it("shows a load error instead of a blank page when the app chunk fails to load", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const loadApp = () =>
      Promise.reject(
        new TypeError("Failed to fetch dynamically imported module")
      )

    await start("http://localhost:8000", loadApp)

    expect(container.querySelector("h1")).toHaveTextContent(
      "The app failed to load"
    )
    expect(container).toHaveTextContent("Reload the page")
    expect(consoleError).toHaveBeenCalledWith(expect.any(TypeError))
    consoleError.mockRestore()
  })

  // Keep this test last. If it times out, its act() stays open and swallows
  // the renders of every later test in the file, which would then fail too.
  it("renders the app when VITE_API_URL is set", async () => {
    await start("http://localhost:8000")

    expect(container.querySelector("h1")).toHaveTextContent(/.+/)
    expect(container).not.toHaveTextContent("VITE_API_URL is not set")
  })
})
