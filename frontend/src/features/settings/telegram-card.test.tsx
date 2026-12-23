import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

const LINK = "https://t.me/taskflow_test_bot?start=one-time-token"

const PASSWORD = "tram-violet-36"

const SIGN_IN_NOTE =
  "The Telegram you connect can also sign in to your TaskFlow account, without your password, through the Mini App: TaskFlow opened inside Telegram. Connect only your own Telegram."

type Status = {
  available: boolean
  linked: boolean
  username: string | null
  linked_at: string | null
}

const notLinked: Status = {
  available: true,
  linked: false,
  username: null,
  linked_at: null,
}
const linked = (username: string | null): Status => ({
  available: true,
  linked: true,
  username,
  linked_at: "2026-12-07T10:00:00Z",
})

/**
 * The Telegram API over a status it keeps, as the server would. `skew` is
 * how far this computer's clock runs ahead of the server's (behind if
 * negative): the server's expires_at is on its own clock.
 */
function stubTelegram(
  initial: Status,
  extra: Record<string, Handler> = {},
  { skew = 0 }: { skew?: number } = {}
) {
  let status = initial
  const calls: string[] = []
  const fetchMock = stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/telegram": () => {
      calls.push("GET")
      return json(200, status)
    },
    "POST /api/v1/telegram/link-token": () => {
      calls.push("POST")
      return json(201, {
        url: LINK,
        expires_at: new Date(Date.now() - skew + 10 * 60_000).toISOString(),
        expires_in: 600,
      })
    },
    "DELETE /api/v1/telegram": () => {
      calls.push("DELETE")
      status = notLinked
      return new Response(null, { status: 204 })
    },
    ...extra,
  })
  return {
    calls,
    fetchMock,
    /** What the bot does on /start: the account is linked now. */
    link: (username: string | null) => (status = linked(username)),
  }
}

function card() {
  return screen.getByRole("region", { name: "Telegram" })
}

async function renderSettings() {
  renderApp("/settings", { token: "tok" })
  await screen.findByRole("heading", { level: 1, name: "Settings" })
  return screen.findByRole("region", { name: "Telegram" })
}

/** The note under the link; the minutes in it are an element of their own. */
function linkNote(region: HTMLElement) {
  return within(region).getByText(
    (_, el) => el?.tagName === "P" && /works once/.test(el.textContent ?? "")
  )
}

type User = ReturnType<typeof userEvent.setup>

/** Presses Connect Telegram; gives the password field that opens. */
async function pressConnect(user: User, region: HTMLElement) {
  await user.click(
    await within(region).findByRole("button", { name: "Connect Telegram" })
  )
  return within(region).findByLabelText("Your password")
}

/** Connect Telegram, the password, Get link. */
async function askForLink(user: User, region: HTMLElement) {
  await user.type(await pressConnect(user, region), PASSWORD)
  await user.click(within(region).getByRole("button", { name: "Get link" }))
}

afterEach(() => {
  vi.useRealTimers()
})

describe("Telegram card", () => {
  it("says so when this server has no bot", async () => {
    stubTelegram({ ...notLinked, available: false })
    const region = await renderSettings()

    expect(
      await within(region).findByText(
        "The Telegram bot is not set up on this server."
      )
    ).toBeInTheDocument()
    expect(
      within(region).queryByRole("button", { name: "Connect Telegram" })
    ).not.toBeInTheDocument()
  })

  // #383: a linked Telegram gets into the account (POST /auth/telegram), so
  // the card says so before the user connects one, not only after.
  it("says that a connected Telegram can sign in, before and after connecting", async () => {
    const user = userEvent.setup()
    const telegram = stubTelegram(notLinked)
    const region = await renderSettings()
    await within(region).findByRole("button", { name: "Connect Telegram" })
    expect(within(region).getByText(SIGN_IN_NOTE)).toBeInTheDocument()

    await askForLink(user, region)
    await within(region).findByRole("link", { name: /Open Telegram/ })
    expect(within(region).getByText(SIGN_IN_NOTE)).toBeInTheDocument()

    telegram.link("someone")
    await within(region).findByText("Connected as @someone", undefined, {
      timeout: 5000,
    })
    expect(within(region).getByText(SIGN_IN_NOTE)).toBeInTheDocument()
  })

  // Without a bot the server refuses POST /auth/telegram (503), linked or not.
  it.each([
    ["not linked", notLinked, "The Telegram bot is not set up on this server."],
    ["linked earlier", linked("someone"), "Connected as @someone"],
  ])(
    "says nothing of signing in without a bot, %s",
    async (_, status, text) => {
      stubTelegram({ ...status, available: false })
      const region = await renderSettings()

      await within(region).findByText(text)
      expect(within(region).queryByText(/sign in/i)).not.toBeInTheDocument()
    }
  )

  // #401: a session left open on a shared computer, or a stolen token, must
  // not be enough to connect a Telegram that signs in without the password.
  it("asks for the password before making a link", async () => {
    const user = userEvent.setup()
    const { calls, fetchMock } = stubTelegram(notLinked)
    const region = await renderSettings()

    const field = await pressConnect(user, region)
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute("autocomplete", "current-password")
    await user.click(within(region).getByRole("button", { name: "Get link" }))
    expect(
      await within(region).findByText("Enter your password.")
    ).toBeInTheDocument()
    expect(calls).not.toContain("POST")

    let body: unknown
    const post = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (request: Request) => {
      if (request.method === "POST") body = await request.clone().json()
      return post(request)
    })
    await user.type(field, `${PASSWORD}{Enter}`)

    // The form went: focus goes to what took its place, not to <body>.
    const open = await within(region).findByRole("link", {
      name: /Open Telegram/,
    })
    expect(open).toHaveFocus()
    expect(body).toEqual({ password: PASSWORD })
  })

  it("does not keep the password once the link is made", async () => {
    const user = userEvent.setup()
    stubTelegram(notLinked)
    const { queryClient } = renderApp("/settings", { token: "tok" })
    const region = await screen.findByRole("region", { name: "Telegram" })

    await askForLink(user, region)
    await within(region).findByRole("link", { name: /Open Telegram/ })

    const kept = () =>
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables)
    await waitFor(() => expect(kept()).not.toContain(PASSWORD))
  })

  it("says when the password is wrong", async () => {
    const user = userEvent.setup()
    stubTelegram(notLinked, {
      "POST /api/v1/telegram/link-token": () =>
        apiError(400, "wrong_password", "The password is incorrect"),
    })
    const region = await renderSettings()

    await askForLink(user, region)

    expect(
      await within(region).findByText("This is not your password.")
    ).toBeInTheDocument()
    expect(within(region).getByLabelText("Your password")).toHaveFocus()
  })

  it("says how long to wait after too many wrong passwords", async () => {
    const user = userEvent.setup()
    stubTelegram(notLinked, {
      "POST /api/v1/telegram/link-token": () =>
        json(429, {
          error: {
            code: "too_many_requests",
            message: "Too many attempts",
            details: { retry_after: 600 },
          },
        }),
    })
    const region = await renderSettings()

    await askForLink(user, region)

    expect(await within(region).findByRole("alert")).toHaveTextContent(
      "Too many attempts. Try again in 10 minutes."
    )
  })

  it("asks a user without a password to set one", async () => {
    stubTelegram(notLinked, {
      "GET /api/v1/auth/sign-in-methods": () =>
        json(200, { password: false, google: null, passkeys: [] }),
    })
    const region = await renderSettings()

    expect(
      await within(region).findByText(/set one under Sign-in methods first/)
    ).toBeInTheDocument()
    expect(
      within(region).queryByRole("button", { name: "Connect Telegram" })
    ).not.toBeInTheDocument()
  })

  it("still asks when sign-in methods fail to load", async () => {
    const user = userEvent.setup()
    stubTelegram(notLinked, {
      "GET /api/v1/auth/sign-in-methods": () =>
        apiError(500, "internal_error", "Internal server error"),
      "POST /api/v1/telegram/link-token": () =>
        apiError(409, "no_password", "Set a password first"),
    })
    const region = await renderSettings()

    await askForLink(user, region)

    expect(await within(region).findByRole("alert")).toHaveTextContent(
      "Set a password first"
    )
  })

  it("goes back on Cancel", async () => {
    const user = userEvent.setup()
    const { calls } = stubTelegram(notLinked)
    const region = await renderSettings()
    await pressConnect(user, region)

    await user.click(within(region).getByRole("button", { name: "Cancel" }))

    expect(
      within(region).getByRole("button", { name: "Connect Telegram" })
    ).toHaveFocus()
    expect(calls).not.toContain("POST")
  })

  it("asks again, with an empty field, once the link has expired", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    stubTelegram(notLinked)
    const region = await renderSettings()
    await askForLink(user, region)
    await within(region).findByRole("link", { name: /Open Telegram/ })
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000 + 1000))

    expect(await pressConnect(user, region)).toHaveValue("")
  })

  it("gives a one-time link to open in Telegram", async () => {
    const user = userEvent.setup()
    const { calls } = stubTelegram(notLinked)
    const region = await renderSettings()

    await askForLink(user, region)

    const open = await within(region).findByRole("link", {
      name: /Open Telegram/,
    })
    expect(open).toHaveAttribute("href", LINK)
    expect(open).toHaveAttribute("target", "_blank")
    expect(open).toHaveAttribute("rel", "noreferrer")
    expect(linkNote(region)).toHaveTextContent("works once, for 10 minutes.")
    expect(calls).toContain("POST")
  })

  it("shows the account once the bot has linked it", async () => {
    const user = userEvent.setup()
    const telegram = stubTelegram(notLinked)
    const region = await renderSettings()
    await askForLink(user, region)
    await within(region).findByRole("link", { name: /Open Telegram/ })

    // The user presses Start in Telegram; the card asks again on its own.
    telegram.link("someone")

    const connected = await within(region).findByText(
      "Connected as @someone",
      undefined,
      { timeout: 5000 }
    )
    // Linked in Telegram, not on this page: a screen reader is told.
    expect(connected.closest("[aria-live=polite]")).not.toBeNull()
    expect(
      within(region).queryByRole("link", { name: /Open Telegram/ })
    ).not.toBeInTheDocument()
  })

  it("says Connected for an account without a username", async () => {
    stubTelegram(linked(null))
    const region = await renderSettings()

    expect(await within(region).findByText("Connected")).toBeInTheDocument()
    expect(within(region).queryByText(/@/)).not.toBeInTheDocument()
  })

  it("disconnects after asking", async () => {
    const user = userEvent.setup()
    const { calls } = stubTelegram(linked("someone"))
    const region = await renderSettings()

    await user.click(
      await within(region).findByRole("button", { name: "Disconnect" })
    )
    const dialog = await screen.findByRole("alertdialog", {
      name: "Disconnect Telegram?",
    })
    expect(dialog).toHaveTextContent(
      "This Telegram will no longer sign in to your account."
    )
    expect(calls).not.toContain("DELETE")
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }))

    // The Disconnect button went with the account: focus goes to the button
    // that takes its place, not to <body>.
    const connect = await within(card()).findByRole("button", {
      name: "Connect Telegram",
    })
    await waitFor(() => expect(connect).toHaveFocus())
    expect(calls).toContain("DELETE")
  })

  // A Google-only user who linked before #401: no Connect button to focus.
  it("moves focus to the note when a user without a password disconnects", async () => {
    const user = userEvent.setup()
    stubTelegram(linked("someone"), {
      "GET /api/v1/auth/sign-in-methods": () =>
        json(200, { password: false, google: null, passkeys: [] }),
    })
    const region = await renderSettings()

    await user.click(
      await within(region).findByRole("button", { name: "Disconnect" })
    )
    const dialog = await screen.findByRole("alertdialog")
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }))

    const note = await within(card()).findByText(/has no password yet/)
    await waitFor(() => expect(note).toHaveFocus())
  })

  it("says why a link could not be made", async () => {
    const user = userEvent.setup()
    stubTelegram(notLinked, {
      "POST /api/v1/telegram/link-token": () =>
        apiError(503, "service_unavailable", "Telegram bot is not configured"),
    })
    const region = await renderSettings()

    await askForLink(user, region)

    expect(await within(region).findByRole("alert")).toHaveTextContent(
      "Telegram bot is not configured"
    )
  })

  it("drops the link when it expires and stops asking", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const { calls } = stubTelegram(notLinked)
    const region = await renderSettings()
    await askForLink(user, region)
    await within(region).findByRole("link", { name: /Open Telegram/ })

    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000 + 1000))

    await waitFor(() =>
      expect(
        within(region).queryByRole("link", { name: /Open Telegram/ })
      ).not.toBeInTheDocument()
    )
    expect(
      within(region).getByText("The link expired. Connect again.")
    ).toBeInTheDocument()
    const asked = calls.filter((c) => c === "GET").length
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(calls.filter((c) => c === "GET").length).toBe(asked)
  })

  // #158: the link lives 10 minutes from the answer, whatever this computer's
  // clock says about the server's expires_at.
  it.each([
    ["ahead of", 20 * 60_000],
    ["behind", -20 * 60_000],
  ])(
    "keeps the link for its lifetime with a clock 20 minutes %s the server's",
    async (_, skew) => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      stubTelegram(notLinked, {}, { skew })
      const region = await renderSettings()
      await askForLink(user, region)
      await within(region).findByRole("link", { name: /Open Telegram/ })
      expect(linkNote(region)).toHaveTextContent("works once, for 10 minutes.")

      await act(() => vi.advanceTimersByTimeAsync(9 * 60_000))
      expect(
        within(region).getByRole("link", { name: /Open Telegram/ })
      ).toBeInTheDocument()

      await act(() => vi.advanceTimersByTimeAsync(60_000 + 1000))
      await waitFor(() =>
        expect(
          within(region).queryByRole("link", { name: /Open Telegram/ })
        ).not.toBeInTheDocument()
      )
      expect(
        within(region).getByText("The link expired. Connect again.")
      ).toBeInTheDocument()
    }
  )

  it("counts the lifetime from when the link was asked for", async () => {
    // The server starts the token's 10 minutes before it answers: a slow
    // answer must not make the card outlive the token.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    stubTelegram(notLinked, {
      "POST /api/v1/telegram/link-token": async () => {
        const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString()
        await new Promise((r) => setTimeout(r, 30_000))
        return json(201, { url: LINK, expires_at: expiresAt, expires_in: 600 })
      },
    })
    const region = await renderSettings()
    await askForLink(user, region)
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    await within(region).findByRole("link", { name: /Open Telegram/ })

    // 10:01 after the request, 9:31 after the answer.
    await act(() => vi.advanceTimersByTimeAsync(9 * 60_000 + 31_000))
    await waitFor(() =>
      expect(
        within(region).queryByRole("link", { name: /Open Telegram/ })
      ).not.toBeInTheDocument()
    )
  })

  it("keeps counting when this computer's clock is set while the link is out", async () => {
    // A clock that runs ahead is what NTP corrects: the wall clock jumps,
    // the time the link has left does not.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    stubTelegram(notLinked)
    const region = await renderSettings()
    await askForLink(user, region)
    await within(region).findByRole("link", { name: /Open Telegram/ })

    vi.setSystemTime(Date.now() - 20 * 60_000)
    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000))
    expect(linkNote(region)).toHaveTextContent("works once, for 6 minutes.")
  })

  it("does not announce the countdown to screen readers", async () => {
    // The card is a polite live region (for "Connected"): a countdown in it
    // would be read out every minute.
    const user = userEvent.setup()
    stubTelegram(notLinked)
    const region = await renderSettings()
    await askForLink(user, region)
    const minutes = await within(region).findByText("10 minutes")
    expect(minutes.closest("[aria-live]")).toHaveAttribute("aria-live", "off")
  })

  it("counts the minutes down while the link is out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    stubTelegram(notLinked)
    const region = await renderSettings()
    await askForLink(user, region)
    await within(region).findByRole("link", { name: /Open Telegram/ })

    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000))
    expect(linkNote(region)).toHaveTextContent("works once, for 6 minutes.")

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 + 30_000))
    expect(linkNote(region)).toHaveTextContent("works once, for 1 minute.")
  })

  it("shows an error with Try again when the status cannot load", async () => {
    stubTelegram(notLinked, {
      "GET /api/v1/telegram": () =>
        apiError(500, "internal_error", "Internal server error"),
    })
    const region = await renderSettings()

    expect(
      await within(region).findByRole("heading", {
        name: "Could not load Telegram",
      })
    ).toBeInTheDocument()
    expect(
      within(region).getByRole("button", { name: "Try again" })
    ).toBeInTheDocument()
  })
})
