import { act, cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { routes } from "@/app/routes"
import { safeFrom } from "@/features/auth/guest-only"
import { TOKEN_STORAGE_KEY, tokenStore } from "@/lib/auth/token-store"
import { apiError, json, renderApp, stubApi, testUser } from "@/test/render-app"
import { project } from "@/test/tasks"

// /projects/7 is a page of its own (not the dashboard) for the tests below;
// its h1 is the project's name.
const launch = project({ id: 7, name: "Launch" })
const projectSeven = { "GET /api/v1/projects/7": () => json(200, launch) }

function loggedInApi() {
  return stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    ...projectSeven,
  })
}

/** Logs out the way a user does: from the account menu. */
async function logOut() {
  await userEvent.click(screen.getByRole("button", { name: /Account menu/ }))
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Log out" })
  )
}

async function heading(name: string) {
  return screen.findByRole("heading", { level: 1, name })
}

// Screen names verbatim from spec 8.2.
const guestScreens: Array<[path: string, heading: string]> = [
  ["/login", "Login"],
  ["/register", "Register"],
]

const protectedScreens: Array<[path: string, heading: string]> = [
  ["/", "Dashboard"],
  ["/tasks", "Tasks"],
  ["/projects", "Projects"],
  ["/projects/7", "Launch"],
  ["/canvas", "Canvas"],
  ["/calendar", "Calendar"],
  ["/habits", "Habits"],
  ["/analytics", "Analytics"],
  ["/assistant", "AI Assistant"],
  ["/settings", "Settings"],
]

describe("routes (spec 8.2)", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(guestScreens)(
    "%s renders the %s screen when logged out",
    async (path, name) => {
      renderApp(path)
      expect(await heading(name)).toBeInTheDocument()
    }
  )

  // Pages load lazily (#148). The first lazy form cleared the page from the
  // shared route definition once loaded: a second router got a blank page.
  it("renders a loaded page again in a new router", async () => {
    loggedInApi()
    renderApp("/projects", { token: "t" })
    expect(await heading("Projects")).toBeInTheDocument()
    cleanup()

    loggedInApi()
    renderApp("/projects", { token: "t" })

    expect(await heading("Projects")).toBeInTheDocument()
  })

  it.each(protectedScreens)(
    "%s renders the %s screen when logged in",
    async (path, name) => {
      loggedInApi()
      renderApp(path, { token: "t" })
      expect(await heading(name)).toBeInTheDocument()
    }
  )

  it("opens /tasks/42 as the task's panel over the Tasks screen", async () => {
    // Task details (spec 4.3.2) is a panel over the Tasks page, which the
    // modal panel hides from assistive technology while it is open.
    loggedInApi()
    renderApp("/tasks/42", { token: "t" })

    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(
      screen.getByRole("heading", { level: 1, name: "Tasks", hidden: true })
    ).toBeInTheDocument()
  })

  it("passes the project id from a deep link to the page", async () => {
    loggedInApi()
    renderApp("/projects/7", { token: "t" })
    expect(await heading("Launch")).toBeInTheDocument()
  })

  it("shows a not-found page for an unknown URL", async () => {
    renderApp("/nope")
    expect(await heading("Page not found")).toBeInTheDocument()
  })

  it("shows the app error page when a page throws while rendering", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    function BrokenPage(): never {
      throw new Error("boom")
    }
    // The app's root errorElement, with a page that throws.
    const router = createMemoryRouter(
      [
        {
          errorElement: routes[0]?.errorElement,
          children: [{ path: "/", element: <BrokenPage /> }],
        },
      ],
      { initialEntries: ["/"] }
    )
    render(<RouterProvider router={router} />)

    expect(await heading("Something went wrong")).toBeInTheDocument()
    expect(
      screen.getByRole("link", { name: "Go to dashboard" })
    ).toBeInTheDocument()
    expect(screen.queryByText(/Unexpected Application Error/)).toBeNull()
  })
})

describe("protected routes", () => {
  it("send a logged-out user to /login", async () => {
    const { router } = renderApp("/tasks")

    expect(await heading("Login")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/login")
  })

  it("return to the deep link after login", async () => {
    loggedInApi()
    const { router } = renderApp("/tasks/42?view=board")
    await heading("Login")

    act(() => tokenStore.setToken("t"))

    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/tasks/42")
    expect(router.state.location.search).toBe("?view=board")
  })

  it("show a loading state while the current user loads", async () => {
    stubApi({ "GET /api/v1/users/me": () => new Promise(() => {}) })
    renderApp("/", { token: "t" })

    expect(await screen.findByRole("status")).toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: "Dashboard" })).toBeNull()
  })

  it("end the session and go to /login when the token is rejected", async () => {
    stubApi({
      "GET /api/v1/users/me": () =>
        apiError(401, "unauthorized", "Invalid or expired token"),
    })
    const { router } = renderApp("/tasks", { token: "stale" })

    expect(await heading("Login")).toBeInTheDocument()
    expect(tokenStore.getState()).toEqual({ token: null, endedBy: "expired" })
    expect(router.state.location.pathname).toBe("/login")
  })

  it("start the next login on the dashboard after a logout", async () => {
    // On a shared computer, the next person must not land on the
    // previous user's page.
    loggedInApi()
    const { router } = renderApp("/projects/7", { token: "a" })
    await heading("Launch")
    await logOut()
    await heading("Login")

    act(() => tokenStore.setToken("b"))

    expect(await heading("Dashboard")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/")
  })

  it("tell the server to end the token on a logout (#328)", async () => {
    const fetchMock = stubApi({
      "GET /api/v1/users/me": () => json(200, testUser),
      "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
    })
    renderApp("/", { token: "a" })
    await heading("Dashboard")
    await logOut()
    await heading("Login")

    const logouts = fetchMock.mock.calls.filter(
      ([request]) => new URL(request.url).pathname === "/api/v1/auth/logout"
    )
    expect(logouts).toHaveLength(1)
    expect(logouts[0][0].headers.get("Authorization")).toBe("Bearer a")
    // A logout the user asked for, not an expired session.
    expect(tokenStore.getState()).toEqual({ token: null, endedBy: "logout" })
  })

  it("log out here even when the server cannot be told (#328)", async () => {
    stubApi({
      "GET /api/v1/users/me": () => json(200, testUser),
      "POST /api/v1/auth/logout": () => apiError(503, "unavailable", "Down"),
    })
    renderApp("/", { token: "a" })
    await heading("Dashboard")
    await logOut()

    expect(await heading("Login")).toBeInTheDocument()
    expect(tokenStore.getState()).toEqual({ token: null, endedBy: "logout" })
  })

  it("still remember a link opened after a logout", async () => {
    loggedInApi()
    const { router } = renderApp("/", { token: "a" })
    await heading("Dashboard")
    await logOut()
    await heading("Login")

    await act(() => router.navigate("/tasks/42"))
    await heading("Login")
    act(() => tokenStore.setToken("b"))

    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/tasks/42")
  })

  it("return to the page after logging in again when the session expired", async () => {
    let expired = false
    stubApi({
      "GET /api/v1/users/me": () =>
        expired
          ? apiError(401, "unauthorized", "Invalid or expired token")
          : json(200, testUser),
      ...projectSeven,
    })
    const { router, queryClient } = renderApp("/projects/7", { token: "a" })
    await heading("Launch")
    expired = true
    await act(() => queryClient.refetchQueries())
    await heading("Login")

    expired = false
    act(() => tokenStore.setToken("b"))

    expect(await heading("Launch")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/projects/7")
  })

  it("offer a retry when the current user cannot be loaded", async () => {
    let up = false
    stubApi({
      "GET /api/v1/users/me": () =>
        up ? json(200, testUser) : apiError(503, "service_unavailable", "Down"),
    })
    renderApp("/", { token: "t" })

    await heading("Could not load your account")
    up = true
    await userEvent.click(screen.getByRole("button", { name: "Try again" }))

    expect(await heading("Dashboard")).toBeInTheDocument()
    expect(tokenStore.getToken()).toBe("t")
  })

  it("keep the open page when a background refetch of the user fails", async () => {
    let up = true
    stubApi({
      "GET /api/v1/users/me": () =>
        up ? json(200, testUser) : apiError(503, "service_unavailable", "Down"),
    })
    const { queryClient } = renderApp("/", { token: "t" })
    await heading("Dashboard")

    // The backend restarts while the user is away; they come back to the tab.
    up = false
    await act(async () => {
      await queryClient.refetchQueries()
      // TanStack Query notifies observers on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(queryClient.getQueryState(["users", "me"])?.status).toBe("error")

    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" }))
    expect(screen.queryByText("Could not load your account")).toBeNull()
    expect(tokenStore.getToken()).toBe("t")
  })

  it("show the current user's email and log out", async () => {
    loggedInApi()
    const { router } = renderApp("/", { token: "t" })
    expect(await screen.findByText(testUser.email)).toBeInTheDocument()

    await logOut()

    expect(await heading("Login")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/login")
    expect(tokenStore.getState()).toEqual({ token: null, endedBy: "logout" })
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })

  it("load the new user after the token changes", async () => {
    stubApi({
      "GET /api/v1/users/me": (request) =>
        json(200, {
          ...testUser,
          email:
            request.headers.get("Authorization") === "Bearer b"
              ? "bob@example.com"
              : testUser.email,
        }),
    })
    renderApp("/", { token: "a" })
    await screen.findByText(testUser.email)

    // Another tab logged in as someone else.
    act(() => tokenStore.setToken("b"))

    // Not even for a moment: the old user's data is gone before the new loads.
    expect(screen.queryByText(testUser.email)).toBeNull()
    expect(await screen.findByText("bob@example.com")).toBeInTheDocument()
  })
})

describe("guest-only routes", () => {
  it("send a logged-in user from /login to the dashboard", async () => {
    loggedInApi()
    const { router } = renderApp("/login", { token: "t" })

    expect(await heading("Dashboard")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/")
  })

  it("send a logged-in user from /register to the dashboard", async () => {
    loggedInApi()
    renderApp("/register", { token: "t" })

    expect(await heading("Dashboard")).toBeInTheDocument()
  })
})

describe("safeFrom", () => {
  it("returns an in-app path from the redirect state", () => {
    expect(safeFrom({ from: "/tasks/42?x=1#c" })).toBe("/tasks/42?x=1#c")
  })

  it.each([
    ["a protocol-relative URL", { from: "//evil.example/x" }],
    ["a backslash trick", { from: "/\\evil.example" }],
    ["an absolute URL", { from: "https://evil.example" }],
    ["a non-string", { from: 42 }],
    ["no state", null],
    ["a string state", "/tasks"],
  ])("rejects %s", (_name, state) => {
    expect(safeFrom(state)).toBeNull()
  })
})
