import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"

import { bootstrap } from "@/app/bootstrap"

let container: HTMLDivElement
let unmount = () => {}

async function start(rawApiUrl: string | undefined) {
  container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  unmount = () => act(() => root.unmount())
  await act(() => bootstrap(root, rawApiUrl))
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
})
