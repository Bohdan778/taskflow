import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

const API = "/api/v1/ai/providers"
const KEY = "sk-ant-api03-" + "A".repeat(80) + "-abcd"

const none = {
  provider: "anthropic",
  name: "Anthropic (Claude)",
  available: true,
  connected: false,
  key_hint: null,
  updated_at: null,
}
const saved = {
  ...none,
  connected: true,
  key_hint: "abcd",
  updated_at: "2026-12-24T05:00:00Z", // 24 Dec in the tests' Pacific/Kiritimati,
}

/** The API over a status it keeps, as the server would. */
function stubKeys(
  initial: Record<string, unknown>,
  extra: Record<string, Handler> = {}
) {
  let status = initial
  const sent: unknown[] = []
  stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    [`GET ${API}`]: () => json(200, [status]),
    [`PUT ${API}/anthropic`]: async (request) => {
      const body = (await request.json()) as { api_key: string }
      sent.push(body)
      status = { ...saved, key_hint: body.api_key.slice(-4) }
      return json(200, status)
    },
    [`DELETE ${API}/anthropic`]: () => {
      status = none
      return new Response(null, { status: 204 })
    },
    ...extra,
  })
  return { sent }
}

async function renderCard() {
  renderApp("/settings", { token: "tok" })
  return screen.findByRole("region", { name: "AI assistant" })
}

describe("AI assistant card", () => {
  it("says so when this server cannot keep keys", async () => {
    stubKeys({ ...none, available: false })
    const card = await renderCard()

    expect(
      await within(card).findByText(
        "The AI assistant is not set up on this server."
      )
    ).toBeInTheDocument()
    expect(within(card).queryByLabelText(/API key/)).not.toBeInTheDocument()
  })

  it("saves a key typed as a password and shows only its end", async () => {
    const { sent } = stubKeys(none)
    const user = userEvent.setup()
    const card = await renderCard()

    const input = await within(card).findByLabelText(
      "Anthropic (Claude) API key"
    )
    expect(input).toHaveAttribute("type", "password")
    expect(input).toHaveAttribute("autocomplete", "off")
    await user.type(input, `  ${KEY} `)
    await user.click(within(card).getByRole("button", { name: "Save key" }))

    expect(await within(card).findByText(/key ending in/)).toHaveTextContent(
      "Anthropic (Claude): key ending in abcd, saved 24 Dec 2026"
    )
    expect(sent).toEqual([{ api_key: KEY }])
    expect(card).not.toHaveTextContent(KEY)
  })

  it("shows why a key was refused and keeps what was typed", async () => {
    stubKeys(none, {
      [`PUT ${API}/anthropic`]: () =>
        apiError(
          400,
          "key_rejected",
          "Anthropic (Claude) did not accept this key. Check that it is active and copied in full."
        ),
    })
    const user = userEvent.setup()
    const card = await renderCard()

    const input = await within(card).findByLabelText(
      "Anthropic (Claude) API key"
    )
    await user.type(input, KEY)
    await user.click(within(card).getByRole("button", { name: "Save key" }))

    expect(
      await within(card).findByText(/did not accept this key/)
    ).toBeInTheDocument()
    expect(input).toHaveAttribute("aria-invalid", "true")
    expect(input).toHaveValue(KEY)
  })

  it("replaces a saved key", async () => {
    const { sent } = stubKeys(saved)
    const user = userEvent.setup()
    const card = await renderCard()

    await user.click(
      await within(card).findByRole("button", { name: "Replace key" })
    )
    const input = within(card).getByLabelText("New Anthropic (Claude) API key")
    expect(input).toHaveFocus()
    await user.type(input, KEY.slice(0, -4) + "wxyz")
    await user.click(within(card).getByRole("button", { name: "Save new key" }))

    expect(await within(card).findByText(/key ending in/)).toHaveTextContent(
      "key ending in wxyz"
    )
    expect(sent).toHaveLength(1)
    expect(
      within(card).queryByLabelText("New Anthropic (Claude) API key")
    ).not.toBeInTheDocument()
  })

  it("removes a saved key after asking, and offers the form again", async () => {
    stubKeys(saved)
    const user = userEvent.setup()
    const card = await renderCard()

    await user.click(
      await within(card).findByRole("button", { name: "Disconnect" })
    )
    const dialog = await screen.findByRole("alertdialog")
    expect(dialog).toHaveTextContent("stays active with the provider")
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }))

    const input = await within(card).findByLabelText(
      "Anthropic (Claude) API key"
    )
    await waitFor(() => expect(input).toHaveFocus())
    expect(within(card).queryByText(/key ending in/)).not.toBeInTheDocument()
  })
})
