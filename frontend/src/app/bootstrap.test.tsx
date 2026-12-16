import { waitFor } from "@testing-library/react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { bootstrap } from "@/app/bootstrap"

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

  // Keep these tests last. If one times out, its act() stays open and
  // swallows the renders of every later test in the file, which would then
  // fail too.
  describe("with the app imported", () => {
    /**
     * The app and its pages take several seconds to import in a full
     * parallel run, near the 5 s per-test limit. Importing them here, with
     * their own limit, keeps that out of the test and its act(), so the test
     * keeps the default limit and a render that hangs still fails fast. Only
     * these tests need the app, so a slow import skips only them. With
     * Recharts in the app (#27) the import passed 15 s in two of four full
     * runs on a busy machine, while it takes about 2 s alone. The pages are
     * chunks of their own since #148: preloadPages loads them too.
     */
    beforeAll(async () => {
      await import("@/app/providers")
      const { preloadPages } = await import("@/app/routes")
      await preloadPages()
    }, 30_000)

    it("renders the app when VITE_API_URL is set", async () => {
      await start("http://localhost:8000")

      // The router shows a page once its chunk has loaded, a few ticks later.
      await waitFor(() =>
        expect(container.querySelector("h1")).toHaveTextContent(/.+/)
      )
      expect(container).not.toHaveTextContent("VITE_API_URL is not set")
    })
  })
})
