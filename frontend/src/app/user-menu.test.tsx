import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it } from "vitest"

import { resetMiniAppForTests, startMiniApp } from "@/lib/telegram/mini-app"
import { json, renderApp, stubApi, testUser } from "@/test/render-app"
import {
  addTelegramWebview,
  launchHash,
  removeTelegramWebview,
} from "@/test/telegram"

afterEach(() => {
  resetMiniAppForTests()
  removeTelegramWebview()
  localStorage.clear()
  sessionStorage.clear()
})

async function openMenu() {
  stubApi({ "GET /api/v1/users/me": () => json(200, testUser) })
  renderApp("/", { token: "tok" })
  await userEvent.click(
    await screen.findByRole("button", { name: /^Account menu/ })
  )
  await screen.findByRole("menuitem", { name: "Log out" })
}

it("offers the themes in the browser", async () => {
  await openMenu()

  expect(
    screen.getAllByRole("menuitemradio").map((item) => item.textContent)
  ).toEqual(["Light", "Dark", "System"])
})

it("offers no theme inside Telegram, which sets it (#204)", async () => {
  addTelegramWebview()
  window.history.replaceState(
    null,
    "",
    `/${launchHash({ theme: { bg_color: "#17212b" } })}`
  )
  startMiniApp()

  await openMenu()

  expect(screen.queryByText("Theme")).not.toBeInTheDocument()
  expect(screen.queryByRole("menuitemradio")).not.toBeInTheDocument()
})
