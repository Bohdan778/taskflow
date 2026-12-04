import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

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

  it("renders the app when VITE_API_URL is set", async () => {
    await start("http://localhost:8000")

    expect(container.querySelector("h1")).toHaveTextContent(/.+/)
    expect(container).not.toHaveTextContent("VITE_API_URL is not set")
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
})
