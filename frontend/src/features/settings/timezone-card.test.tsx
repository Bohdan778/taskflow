import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { kyivSettings } from "@/test/calendar"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

/** The settings API over a timezone it keeps, as the server would. */
function stubSettings(timezone: string, extra: Record<string, Handler> = {}) {
  let saved = timezone
  const patched: unknown[] = []
  const fetchMock = stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/telegram": () =>
      json(200, {
        available: false,
        linked: false,
        username: null,
        linked_at: null,
      }),
    "GET /api/v1/users/me/settings": () =>
      json(200, { ...kyivSettings, timezone: saved }),
    "PATCH /api/v1/users/me/settings": async (request) => {
      const body = (await request.json()) as { timezone: string }
      patched.push(body)
      saved = body.timezone
      return json(200, { ...kyivSettings, timezone: saved })
    },
    ...extra,
  })
  return { patched, fetchMock }
}

function asked(fetchMock: ReturnType<typeof stubApi>, route: string): number {
  return fetchMock.mock.calls.filter(
    ([request]) =>
      `${request.method} ${new URL(request.url).pathname}` === route
  ).length
}

async function renderTimezone() {
  const rendered = renderApp("/settings", { token: "tok" })
  const region = await screen.findByRole("region", { name: "Time zone" })
  // The saved zone is chosen once the settings are in.
  await waitFor(() =>
    expect(within(region).getByLabelText("Time zone")).not.toHaveValue("")
  )
  return { ...rendered, region }
}

// This device's zone, as the browser names it; null for the real one.
// Only browserTimezone is replaced: Intl itself stays real, so zone names
// are still compared as the browser compares them.
const device = vi.hoisted(() => ({ zone: null as string | null }))
vi.mock("@/lib/timezone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/timezone")>()
  return {
    ...actual,
    browserTimezone: () => device.zone ?? actual.browserTimezone(),
  }
})

afterEach(() => {
  device.zone = null
  vi.restoreAllMocks()
})

describe("Time zone card", () => {
  it("shows the saved time zone, with nothing to save yet", async () => {
    // Europe/Kyiv is a name the browser's list may not have (it has
    // Europe/Kiev): the saved one is offered anyway.
    stubSettings("Europe/Kyiv")
    const { region } = await renderTimezone()

    expect(within(region).getByLabelText("Time zone")).toHaveValue(
      "Europe/Kyiv"
    )
    expect(
      within(region).getByRole("button", { name: "Save" })
    ).toHaveAttribute("aria-disabled", "true")
  })

  it("offers UTC, which the browser's list of zones leaves out", async () => {
    stubSettings("Europe/Kyiv")
    const { region } = await renderTimezone()

    expect(
      within(region).getByRole("option", { name: "UTC" })
    ).toBeInTheDocument()
    expect(
      within(region).getByRole("option", { name: "America/New York" })
    ).toHaveValue("America/New_York")
  })

  it("saves the chosen time zone and refreshes what depends on it", async () => {
    const user = userEvent.setup()
    const { patched, fetchMock } = stubSettings("Europe/Kyiv")
    const { region } = await renderTimezone()
    const telegramAsked = asked(fetchMock, "GET /api/v1/telegram")
    const settingsAsked = asked(fetchMock, "GET /api/v1/users/me/settings")

    await user.selectOptions(
      within(region).getByLabelText("Time zone"),
      "America/New_York"
    )
    await user.click(within(region).getByRole("button", { name: "Save" }))

    expect(await within(region).findByText("Time zone saved")).toBeVisible()
    expect(patched).toEqual([{ timezone: "America/New_York" }])
    expect(within(region).getByLabelText("Time zone")).toHaveValue(
      "America/New_York"
    )
    expect(
      within(region).getByRole("button", { name: "Save" })
    ).toHaveAttribute("aria-disabled", "true")
    // "Today" moved for every page: other queries are asked again too.
    await waitFor(() =>
      expect(asked(fetchMock, "GET /api/v1/telegram")).toBeGreaterThan(
        telegramAsked
      )
    )
    // The settings themselves came with the PATCH answer: not asked again.
    expect(asked(fetchMock, "GET /api/v1/users/me/settings")).toBe(
      settingsAsked
    )
  })

  it("says why the time zone was not saved, next to the field", async () => {
    const user = userEvent.setup()
    stubSettings("Europe/Kyiv", {
      "PATCH /api/v1/users/me/settings": () =>
        apiError(422, "validation_error", "unknown timezone"),
    })
    const { region } = await renderTimezone()

    await user.selectOptions(
      within(region).getByLabelText("Time zone"),
      "Asia/Tokyo"
    )
    await user.click(within(region).getByRole("button", { name: "Save" }))

    const select = within(region).getByLabelText("Time zone")
    await waitFor(() => expect(select).toHaveAttribute("aria-invalid", "true"))
    expect(select).toHaveAccessibleDescription(/unknown timezone/i)
    // The choice stays, to try again.
    expect(select).toHaveValue("Asia/Tokyo")
    expect(
      within(region).getByRole("button", { name: "Save" })
    ).not.toHaveAttribute("aria-disabled", "true")
  })

  it("keeps a zone chosen while the last one was being saved", async () => {
    const user = userEvent.setup()
    let answer!: () => void
    const { patched } = stubSettings("Europe/Kyiv", {
      "PATCH /api/v1/users/me/settings": async (request) => {
        patched.push(await request.json())
        await new Promise<void>((resolve) => (answer = resolve))
        return json(200, { ...kyivSettings, timezone: "America/New_York" })
      },
    })
    const { region } = await renderTimezone()
    const select = within(region).getByLabelText("Time zone")

    await user.selectOptions(select, "America/New_York")
    await user.click(within(region).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(patched).toHaveLength(1))
    await user.selectOptions(select, "Asia/Tokyo")
    answer()

    expect(await within(region).findByText("Time zone saved")).toBeVisible()
    // The newer choice is still there, waiting to be saved.
    expect(select).toHaveValue("Asia/Tokyo")
    expect(
      within(region).getByRole("button", { name: "Save" })
    ).not.toHaveAttribute("aria-disabled", "true")
  })

  it("picks this device's time zone when it differs", async () => {
    const user = userEvent.setup()
    device.zone = "Asia/Tokyo"
    const { patched } = stubSettings("Europe/Kyiv")
    const { region } = await renderTimezone()

    await user.click(
      within(region).getByRole("button", {
        name: "Use this device's time zone (Asia/Tokyo)",
      })
    )

    expect(within(region).getByLabelText("Time zone")).toHaveValue("Asia/Tokyo")
    // Chosen, not saved yet.
    expect(patched).toEqual([])
    const save = within(region).getByRole("button", { name: "Save" })
    expect(save).not.toHaveAttribute("aria-disabled", "true")
    // The button pressed is gone; focus goes on to the next step, not <body>.
    expect(save).toHaveFocus()
  })

  it("does not offer the device's time zone when it is the saved one", async () => {
    device.zone = "Europe/Kyiv"
    stubSettings("Europe/Kyiv")
    const { region } = await renderTimezone()

    expect(
      within(region).queryByRole("button", { name: /device's time zone/ })
    ).not.toBeInTheDocument()
  })

  it("takes another name of the saved zone for the same zone", async () => {
    // Chrome names Kyiv by its old name, Europe/Kiev; the API says
    // Europe/Kyiv. They are one zone: no device button, one option.
    device.zone = "Europe/Kiev"
    stubSettings("Europe/Kyiv")
    const { region } = await renderTimezone()

    expect(
      within(region).queryByRole("button", { name: /device's time zone/ })
    ).not.toBeInTheDocument()
    const kyiv = within(region)
      .getAllByRole("option")
      .filter((option) =>
        ["Europe/Kiev", "Europe/Kyiv"].includes(option.textContent ?? "")
      )
    expect(kyiv.map((option) => option.textContent)).toEqual(["Europe/Kyiv"])
  })
})
