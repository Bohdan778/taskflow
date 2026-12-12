import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { leaveTo } from "@/lib/leave-to"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

vi.mock("@/lib/leave-to", () => ({ leaveTo: vi.fn() }))

const API = "/api/v1/integrations/google-calendar"
const CONSENT = "https://accounts.google.com/o/oauth2/v2/auth?state=s"
const CALLBACK = "/settings/google-calendar/callback"

const notConnected = {
  available: true,
  status: null,
  email: null,
  connected_at: null,
  last_synced_at: null,
  last_error: null,
}
const connected = {
  available: true,
  status: "connected",
  email: "ann@gmail.com",
  connected_at: "2026-12-11T10:00:00Z",
  last_synced_at: "2026-12-11T10:01:00Z",
  last_error: null,
}

/** The API over a status it keeps, as the server would. */
function stubGoogle(
  initial: Record<string, unknown>,
  extra: Record<string, Handler> = {}
) {
  let status = initial
  const sent: unknown[] = []
  const fetchMock = stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    [`GET ${API}`]: () => json(200, status),
    [`POST ${API}/authorize`]: () => json(200, { url: CONSENT }),
    [`POST ${API}/callback`]: async (request) => {
      sent.push(await request.json())
      status = connected
      return json(200, status)
    },
    [`DELETE ${API}`]: () => {
      status = notConnected
      return new Response(null, { status: 204 })
    },
    ...extra,
  })
  return { sent, fetchMock }
}

async function renderCard() {
  renderApp("/settings", { token: "tok" })
  return screen.findByRole("region", { name: "Google Calendar" })
}

beforeEach(() => {
  vi.mocked(leaveTo).mockClear()
})

describe("Google Calendar card", () => {
  it("says so when this server cannot connect Google", async () => {
    stubGoogle({ ...notConnected, available: false })
    const card = await renderCard()

    expect(
      await within(card).findByText(
        "Google Calendar is not set up on this server."
      )
    ).toBeInTheDocument()
    expect(within(card).queryByRole("button")).not.toBeInTheDocument()
  })

  it("sends the user to Google's consent page", async () => {
    const user = userEvent.setup()
    stubGoogle(notConnected)
    const card = await renderCard()

    await user.click(
      await within(card).findByRole("button", {
        name: "Connect Google Calendar",
      })
    )

    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith(CONSENT))
  })

  it("says why connecting could not start", async () => {
    const user = userEvent.setup()
    stubGoogle(notConnected, {
      [`POST ${API}/authorize`]: () =>
        apiError(
          503,
          "service_unavailable",
          "Google Calendar is not configured"
        ),
    })
    const card = await renderCard()

    await user.click(
      await within(card).findByRole("button", {
        name: "Connect Google Calendar",
      })
    )

    expect(await within(card).findByRole("alert")).toHaveTextContent(
      "Google Calendar is not configured"
    )
    expect(leaveTo).not.toHaveBeenCalled()
  })

  it.each([
    ["ann@gmail.com", "Connected as ann@gmail.com"],
    [null, "Connected"],
  ])("names the connected account (%s)", async (email, text) => {
    stubGoogle({ ...connected, email })
    const card = await renderCard()

    expect(await within(card).findByText(text)).toBeInTheDocument()
  })

  it("disconnects after asking", async () => {
    const user = userEvent.setup()
    const { fetchMock } = stubGoogle(connected)
    const card = await renderCard()
    const deletes = () =>
      fetchMock.mock.calls.filter(([request]) => request.method === "DELETE")

    await user.click(
      await within(card).findByRole("button", { name: "Disconnect" })
    )
    const dialog = await screen.findByRole("alertdialog", {
      name: "Disconnect Google Calendar?",
    })
    expect(deletes()).toHaveLength(0)
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }))

    const connect = await screen.findByRole("button", {
      name: "Connect Google Calendar",
    })
    await waitFor(() => expect(connect).toHaveFocus())
    expect(deletes()).toHaveLength(1)
  })

  it("offers to reconnect when Google no longer accepts the access", async () => {
    const user = userEvent.setup()
    stubGoogle({ ...connected, status: "reconnect_required" })
    const card = await renderCard()

    expect(
      await within(card).findByText(/no longer has access to ann@gmail\.com/)
    ).toBeInTheDocument()
    expect(
      within(card).getByRole("button", { name: "Disconnect" })
    ).toBeInTheDocument()
    await user.click(within(card).getByRole("button", { name: "Reconnect" }))

    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith(CONSENT))
  })

  it("says when copying events to Google ran into a problem", async () => {
    stubGoogle({ ...connected, last_error: "event write: HTTP 503" })
    const card = await renderCard()

    expect(
      await within(card).findByText(/Some events could not be copied/)
    ).toBeInTheDocument()
    expect(within(card).queryByText(/HTTP 503/)).not.toBeInTheDocument()
  })

  it("says nothing of problems while copying goes well", async () => {
    stubGoogle(connected)
    const card = await renderCard()

    expect(
      await within(card).findByText("Connected as ann@gmail.com")
    ).toBeInTheDocument()
    expect(
      within(card).queryByText(/could not be copied/)
    ).not.toBeInTheDocument()
  })
})

describe("Google Calendar callback page", () => {
  it("passes the code on once and shows the account in Settings", async () => {
    const { sent } = stubGoogle(notConnected)
    // strict: the page mounts twice, and the code works only once.
    const { router } = renderApp(`${CALLBACK}?state=s%2F1&code=4%2Fabc`, {
      token: "tok",
      strict: true,
    })

    expect(
      await screen.findByText("Connected as ann@gmail.com")
    ).toBeInTheDocument()
    expect(sent).toEqual([{ code: "4/abc", state: "s/1" }])
    // The code does not stay in the address or behind Back.
    expect(router.state.location).toMatchObject({
      pathname: "/settings",
      search: "",
    })
    expect(router.state.historyAction).toBe("REPLACE")
  })

  it("finishes after a login when the session ended meanwhile", async () => {
    const user = userEvent.setup()
    const sent: (string | null)[] = []
    stubGoogle(notConnected, {
      "GET /api/v1/users/me": () => json(200, testUser),
      "POST /api/v1/auth/login": () =>
        json(200, { access_token: "new", token_type: "bearer" }),
      [`POST ${API}/callback`]: async (request) => {
        const { code } = (await request.json()) as { code: string }
        const login = request.headers.get("Authorization")
        sent.push(`${login} ${code}`)
        return login === "Bearer new"
          ? json(200, connected)
          : apiError(401, "unauthorized", "Invalid or expired token")
      },
    })
    renderApp(`${CALLBACK}?state=s&code=c`, { token: "old" })

    await user.type(await screen.findByLabelText("Email"), testUser.email)
    await user.type(screen.getByLabelText("Password"), "password123")
    await user.click(screen.getByRole("button", { name: "Log in" }))

    await waitFor(() => expect(sent).toEqual(["Bearer old c", "Bearer new c"]))
    expect(
      await screen.findByRole("heading", { level: 1, name: "Settings" })
    ).toBeInTheDocument()
  })

  it("shows why connecting failed and lets the user start again", async () => {
    const user = userEvent.setup()
    const message = "This Google sign-in has expired. Connect again."
    const refuse = vi.fn(() => apiError(400, "bad_request", message))
    stubGoogle(notConnected, { [`POST ${API}/callback`]: refuse })
    renderApp(`${CALLBACK}?state=s&code=c`, { token: "tok" })

    expect(await screen.findByRole("alert")).toHaveTextContent(message)
    expect(
      screen.getByRole("link", { name: "Back to Settings" })
    ).toHaveAttribute("href", "/settings")
    await user.click(
      screen.getByRole("button", { name: "Connect Google Calendar" })
    )

    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith(CONSENT))
    expect(refuse).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["cancelled at Google", "?error=access_denied&state=s"],
    ["opened without Google's answer", ""],
  ])("connects nothing when %s", async (_, search) => {
    const { sent } = stubGoogle(notConnected)
    renderApp(`${CALLBACK}${search}`, { token: "tok" })

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google Calendar was not connected."
    )
    expect(sent).toEqual([])
  })
})
