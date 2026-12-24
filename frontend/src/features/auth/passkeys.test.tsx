import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  base64urlToBytes,
  bytesToBase64url,
  creationOptions,
  requestOptions,
} from "@/features/auth/passkeys"
import type { SignInMethods } from "@/features/settings/sign-in-methods-api"
import { tokenStore } from "@/lib/auth/token-store"
import { kyivSettings } from "@/test/calendar"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

const bytes = (...values: number[]) => new Uint8Array(values).buffer

/** What the browser's PublicKeyCredential gives for an answer. */
class FakeCredential {
  id = "Y3JlZA"
  rawId = bytes(99, 114, 101, 100)
  type = "public-key"
  authenticatorAttachment = "platform"
  readonly response: object
  constructor(response: object) {
    this.response = response
  }
  getClientExtensionResults() {
    return {}
  }
}

const created = () =>
  new FakeCredential({
    clientDataJSON: bytes(1, 2),
    attestationObject: bytes(3, 4),
    getTransports: () => ["internal", "hybrid"],
  })

const asserted = () =>
  new FakeCredential({
    clientDataJSON: bytes(1, 2),
    authenticatorData: bytes(5),
    signature: bytes(6, 7),
    userHandle: bytes(8),
  })

let conditional = false
const credentials = { create: vi.fn(), get: vi.fn() }

beforeEach(() => {
  conditional = false
  credentials.create.mockReset()
  credentials.get.mockReset()
  vi.stubGlobal(
    "PublicKeyCredential",
    Object.assign(FakeCredential, {
      isConditionalMediationAvailable: async () => conditional,
    })
  )
  Object.defineProperty(navigator, "credentials", {
    value: credentials,
    configurable: true,
  })
})

afterEach(() => {
  Object.defineProperty(navigator, "credentials", {
    value: undefined,
    configurable: true,
  })
})

function requestsTo(fetchMock: ReturnType<typeof stubApi>, key: string) {
  return fetchMock.mock.calls
    .map(([request]) => request as Request)
    .filter((r) => `${r.method} ${new URL(r.url).pathname}` === key)
}

const loginOptions = () =>
  json(200, {
    ceremony: "cer-login",
    options: {
      challenge: "AQID",
      rpId: "localhost",
      userVerification: "required",
    },
  })

describe("passkey options and answers", () => {
  it("turns base64url into bytes and back", () => {
    const value = bytes(251, 255, 0, 62, 63)
    expect(bytesToBase64url(base64urlToBytes(bytesToBase64url(value)))).toBe(
      "-_8APj8"
    )
  })

  it("gives navigator.credentials binary challenges and ids", () => {
    const create = creationOptions({
      challenge: "AQID",
      rp: { id: "localhost", name: "TaskFlow" },
      user: { id: "BAU", name: "ann@example.com", displayName: "ann" },
      excludeCredentials: [{ id: "Bgc", type: "public-key" }],
    })
    expect(new Uint8Array(create.challenge as ArrayBuffer)).toEqual(
      new Uint8Array([1, 2, 3])
    )
    expect(new Uint8Array(create.user.id as ArrayBuffer)).toEqual(
      new Uint8Array([4, 5])
    )
    expect(
      new Uint8Array(create.excludeCredentials![0].id as ArrayBuffer)
    ).toEqual(new Uint8Array([6, 7]))
    const request = requestOptions({ challenge: "AQID" })
    expect(request.allowCredentials).toEqual([])
  })
})

describe("Sign in with a passkey", () => {
  it("signs in with the passkey the user picks in the browser's dialog", async () => {
    credentials.get.mockResolvedValue(asserted())
    const fetchMock = stubApi({
      "POST /api/v1/auth/passkeys/login/options": loginOptions,
      "POST /api/v1/auth/passkeys/login": () =>
        json(200, { access_token: "tok-passkey", token_type: "bearer" }),
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
      "GET /api/v1/users/me": () => json(200, testUser),
    })
    renderApp("/login")

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in with a passkey" })
    )

    await waitFor(() => expect(tokenStore.getToken()).toBe("tok-passkey"))
    const [sent] = requestsTo(fetchMock, "POST /api/v1/auth/passkeys/login")
    expect(await sent.json()).toEqual({
      ceremony: "cer-login",
      credential: {
        id: "Y3JlZA",
        rawId: "Y3JlZA",
        type: "public-key",
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
        response: {
          clientDataJSON: "AQI",
          authenticatorData: "BQ",
          signature: "Bgc",
          userHandle: "CA",
        },
      },
    })
    expect(credentials.get.mock.calls.at(-1)![0].mediation).toBe("optional")
  })

  it("offers passkeys in the email field's suggestions where the browser can", async () => {
    conditional = true
    let pick: (credential: FakeCredential) => void = () => {}
    credentials.get.mockReturnValue(
      new Promise<FakeCredential>((resolve) => (pick = resolve))
    )
    stubApi({
      "POST /api/v1/auth/passkeys/login/options": loginOptions,
      "POST /api/v1/auth/passkeys/login": () =>
        json(200, { access_token: "tok-autofill", token_type: "bearer" }),
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
      "GET /api/v1/users/me": () => json(200, testUser),
    })
    renderApp("/login")

    expect(await screen.findByLabelText("Email")).toHaveAttribute(
      "autocomplete",
      "username webauthn"
    )
    await waitFor(() => expect(credentials.get).toHaveBeenCalled())
    expect(credentials.get.mock.calls[0][0].mediation).toBe("conditional")
    pick(asserted())
    await waitFor(() => expect(tokenStore.getToken()).toBe("tok-autofill"))
  })

  it("says nothing when the user closes the dialog", async () => {
    credentials.get.mockRejectedValue(
      new DOMException("closed", "NotAllowedError")
    )
    stubApi({
      "POST /api/v1/auth/passkeys/login/options": loginOptions,
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
    })
    renderApp("/login")

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in with a passkey" })
    )

    await waitFor(() => expect(credentials.get).toHaveBeenCalled())
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(tokenStore.getToken()).toBeNull()
  })

  it("explains a passkey no account has", async () => {
    credentials.get.mockResolvedValue(asserted())
    stubApi({
      "POST /api/v1/auth/passkeys/login/options": loginOptions,
      "POST /api/v1/auth/passkeys/login": () =>
        apiError(401, "unknown_passkey", "This passkey does not sign in."),
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
    })
    renderApp("/login")

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in with a passkey" })
    )

    expect(
      await screen.findByText(/may have been removed in Settings/)
    ).toBeInTheDocument()
  })

  it("shows nothing when the email field's request cannot start", async () => {
    conditional = true
    const fetchMock = stubApi({
      "POST /api/v1/auth/passkeys/login/options": () =>
        apiError(429, "rate_limited", "Too many requests."),
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
    })
    renderApp("/login")

    await waitFor(() =>
      expect(
        requestsTo(fetchMock, "POST /api/v1/auth/passkeys/login/options")
      ).toHaveLength(1)
    )
    await screen.findByRole("button", { name: "Sign in with a passkey" })
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(credentials.get).not.toHaveBeenCalled()
  })

  it("the button closes the email field's request before opening its own", async () => {
    conditional = true
    credentials.get.mockImplementation(
      ({ signal, mediation }: { signal: AbortSignal; mediation: string }) =>
        mediation === "conditional"
          ? new Promise((_, reject) =>
              signal.addEventListener("abort", () =>
                reject(new DOMException("aborted", "AbortError"))
              )
            )
          : Promise.resolve(asserted())
    )
    stubApi({
      "POST /api/v1/auth/passkeys/login/options": loginOptions,
      "POST /api/v1/auth/passkeys/login": () =>
        json(200, { access_token: "tok-button", token_type: "bearer" }),
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
      "GET /api/v1/users/me": () => json(200, testUser),
    })
    renderApp("/login")
    await waitFor(() => expect(credentials.get).toHaveBeenCalledTimes(1))
    const autofillSignal: AbortSignal = credentials.get.mock.calls[0][0].signal

    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with a passkey" })
    )

    await waitFor(() => expect(tokenStore.getToken()).toBe("tok-button"))
    expect(autofillSignal.aborted).toBe(true)
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("tells the password manager about a passkey no account has", async () => {
    const signalUnknownCredential = vi.fn(async () => {})
    vi.stubGlobal(
      "PublicKeyCredential",
      Object.assign(FakeCredential, {
        isConditionalMediationAvailable: async () => false,
        signalUnknownCredential,
      })
    )
    credentials.get.mockResolvedValue(asserted())
    stubApi({
      "POST /api/v1/auth/passkeys/login/options": loginOptions,
      "POST /api/v1/auth/passkeys/login": () =>
        apiError(401, "unknown_passkey", "This passkey does not sign in."),
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
    })
    renderApp("/login")

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in with a passkey" })
    )

    await waitFor(() =>
      expect(signalUnknownCredential).toHaveBeenCalledWith({
        rpId: "localhost",
        credentialId: "Y3JlZA",
      })
    )
  })

  it("is not offered in a browser without passkeys", async () => {
    vi.stubGlobal("PublicKeyCredential", undefined)
    stubApi({
      "GET /api/v1/auth/google/status": () => json(200, { enabled: false }),
    })
    renderApp("/login")

    await screen.findByRole("button", { name: "Log in" })
    expect(
      screen.queryByRole("button", { name: "Sign in with a passkey" })
    ).not.toBeInTheDocument()
  })
})

function stubSettings(extra: Record<string, Handler>) {
  return stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/users/me/settings": () => json(200, kyivSettings),
    "GET /api/v1/telegram/status": () =>
      json(200, {
        available: false,
        linked: false,
        username: null,
        linked_at: null,
      }),
    "GET /api/v1/integrations/google-calendar": () =>
      json(200, { available: false, connected: false }),
    ...extra,
  })
}

const passkey = {
  id: 7,
  name: "Work laptop",
  created_at: "2026-12-20T05:00:00Z",
  last_used_at: null,
  backed_up: true,
}

describe("Passkeys in Settings", () => {
  const withPassword: SignInMethods = {
    password: true,
    google: null,
    google_available: false,
    passkeys: [],
  }

  it("adds a passkey under the name given", async () => {
    let methods = withPassword
    credentials.create.mockResolvedValue(created())
    const fetchMock = stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, methods),
      "POST /api/v1/auth/passkeys/register/options": () =>
        json(200, {
          ceremony: "cer-add",
          options: {
            challenge: "AQID",
            rp: { id: "localhost", name: "TaskFlow" },
            user: { id: "BAU", name: "ann@example.com", displayName: "ann" },
            excludeCredentials: [],
          },
        }),
      "POST /api/v1/auth/passkeys/register": () => {
        methods = { ...methods, passkeys: [passkey] }
        return json(201, passkey)
      },
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    const user = userEvent.setup()

    await user.type(
      await within(card).findByLabelText("Name (optional)"),
      "Work laptop"
    )
    await user.click(
      within(card).getByRole("button", { name: "Add a passkey" })
    )

    expect(
      await within(card).findByText(
        "Work laptop added. You can sign in with it now."
      )
    ).toBeInTheDocument()
    const list = within(card).getByRole("list", { name: "Your passkeys" })
    expect(within(list).getByText("Synced")).toBeInTheDocument()
    expect(within(list).getByText(/Added 20 Dec 2026/)).toBeInTheDocument()
    const [sent] = requestsTo(fetchMock, "POST /api/v1/auth/passkeys/register")
    expect(await sent.json()).toEqual({
      ceremony: "cer-add",
      name: "Work laptop",
      credential: {
        id: "Y3JlZA",
        rawId: "Y3JlZA",
        type: "public-key",
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
        response: {
          clientDataJSON: "AQI",
          attestationObject: "AwQ",
          transports: ["internal", "hybrid"],
        },
      },
    })
  })

  it("says so when this device already has a passkey of the account", async () => {
    credentials.create.mockRejectedValue(
      new DOMException("exists", "InvalidStateError")
    )
    stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, withPassword),
      "POST /api/v1/auth/passkeys/register/options": () =>
        json(200, {
          ceremony: "cer-add",
          options: {
            challenge: "AQID",
            user: { id: "BAU", name: "ann@example.com" },
          },
        }),
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })

    await userEvent.click(
      await within(card).findByRole("button", { name: "Add a passkey" })
    )

    expect(
      await within(card).findByText(
        "This device already has a passkey for your account."
      )
    ).toBeInTheDocument()
  })

  const addOptions = () =>
    json(200, {
      ceremony: "cer-add",
      options: {
        challenge: "AQID",
        user: { id: "BAU", name: "ann@example.com" },
      },
    })
  const mfaOn = () =>
    json(200, {
      available: true,
      enabled: true,
      enabled_at: "2026-12-23T10:00:00Z",
      backup_codes_left: 10,
      reminder: false,
    })

  it("with two-step login on, asks for the password before adding (#395)", async () => {
    let methods = withPassword
    credentials.create.mockResolvedValue(created())
    const fetchMock = stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, methods),
      "GET /api/v1/auth/mfa": mfaOn,
      "POST /api/v1/auth/passkeys/register/options": addOptions,
      "POST /api/v1/auth/passkeys/register": () => {
        methods = { ...methods, passkeys: [passkey] }
        return json(201, passkey)
      },
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    const user = userEvent.setup()
    // The badge of the two-step login card: its status has come.
    await screen.findByText("On")

    await user.type(
      await within(card).findByLabelText("Name (optional)"),
      "Work laptop"
    )
    await user.click(
      within(card).getByRole("button", { name: "Add a passkey" })
    )
    const form = within(card).getByRole("form", {
      name: "Confirm adding a passkey",
    })
    expect(
      requestsTo(fetchMock, "POST /api/v1/auth/passkeys/register/options")
    ).toHaveLength(0)
    await user.type(within(form).getByLabelText("Your password"), "secret")
    await user.click(
      within(form).getByRole("button", { name: "Add a passkey" })
    )

    expect(
      await within(card).findByText(
        "Work laptop added. You can sign in with it now."
      )
    ).toBeInTheDocument()
    const [options] = requestsTo(
      fetchMock,
      "POST /api/v1/auth/passkeys/register/options"
    )
    expect(await options.json()).toEqual({ password: "secret" })
    expect(
      within(card).queryByRole("form", { name: "Confirm adding a passkey" })
    ).not.toBeInTheDocument()
  })

  it("says a wrong code under the field, once", async () => {
    stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, withPassword),
      "GET /api/v1/auth/mfa": mfaOn,
      "POST /api/v1/auth/passkeys/register/options": () =>
        apiError(
          400,
          "wrong_code",
          "The code is incorrect or was already used"
        ),
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    const user = userEvent.setup()
    await screen.findByText("On")

    await user.click(
      await within(card).findByRole("button", { name: "Add a passkey" })
    )
    const form = within(card).getByRole("form", {
      name: "Confirm adding a passkey",
    })
    await user.click(
      within(form).getByRole("button", { name: "Use a code instead" })
    )
    // Taken before the browser's dialog: closing it does not give it back.
    expect(
      within(card).getByText(
        "A backup code is used up even if you then cancel adding."
      )
    ).toBeInTheDocument()
    await user.type(
      within(card).getByLabelText("Code from the app, or a backup code"),
      "123456"
    )
    await user.click(
      within(card).getByRole("button", { name: "Add a passkey" })
    )

    expect(
      await within(card).findByText(
        "This code is incorrect or was already used."
      )
    ).toBeInTheDocument()
    expect(
      within(card).getAllByText(/incorrect or was already used/)
    ).toHaveLength(1)
    expect(credentials.create).not.toHaveBeenCalled()
  })

  it("asks for the password when the server says two-step login is on", async () => {
    // GET /auth/mfa failed, or two-step login was turned on elsewhere.
    let asked = 0
    credentials.create.mockResolvedValue(null)
    stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, withPassword),
      "POST /api/v1/auth/passkeys/register/options": () =>
        ++asked === 1
          ? apiError(403, "mfa_confirmation_required", "Confirm first")
          : addOptions(),
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole("button", { name: "Add a passkey" })
    )
    const form = await within(card).findByRole("form", {
      name: "Confirm adding a passkey",
    })
    expect(within(card).queryByRole("alert")).not.toBeInTheDocument()
    await user.type(within(form).getByLabelText("Your password"), "secret")
    await user.click(
      within(form).getByRole("button", { name: "Add a passkey" })
    )
    // The user closed the browser's dialog: back to the plain button.
    expect(
      await within(card).findByRole("form", { name: "Add a passkey" })
    ).toBeInTheDocument()
    expect(asked).toBe(2)
  })

  it("removes a passkey after asking", async () => {
    let methods = { ...withPassword, passkeys: [passkey] }
    const fetchMock = stubSettings({
      "GET /api/v1/auth/sign-in-methods": () => json(200, methods),
      "DELETE /api/v1/auth/passkeys/7": () => {
        methods = { ...methods, passkeys: [] }
        return new Response(null, { status: 204 })
      },
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })
    const user = userEvent.setup()

    await user.click(
      await within(card).findByRole("button", { name: "Remove Work laptop" })
    )
    const dialog = await screen.findByRole("alertdialog")
    await user.click(within(dialog).getByRole("button", { name: "Remove" }))

    await waitFor(() =>
      expect(
        within(card).queryByRole("list", { name: "Your passkeys" })
      ).not.toBeInTheDocument()
    )
    expect(
      requestsTo(fetchMock, "DELETE /api/v1/auth/passkeys/7")
    ).toHaveLength(1)
    // Not lost to <body> with the removed row.
    await waitFor(() =>
      expect(
        within(card).getByRole("button", { name: "Add a passkey" })
      ).toHaveFocus()
    )
  })

  it("keeps the last way in, and lets Google go while a passkey is left", async () => {
    stubSettings({
      "GET /api/v1/auth/sign-in-methods": () =>
        json(200, {
          password: false,
          google: null,
          google_available: false,
          passkeys: [passkey],
        } satisfies SignInMethods),
    })
    renderApp("/settings", { token: "tok" })
    const card = await screen.findByRole("region", { name: "Sign-in methods" })

    expect(
      await within(card).findByText("Your only way to sign in")
    ).toBeInTheDocument()
    expect(
      within(card).queryByRole("button", { name: "Remove Work laptop" })
    ).not.toBeInTheDocument()
  })
})
