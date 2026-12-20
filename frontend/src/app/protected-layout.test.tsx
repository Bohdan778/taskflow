import { act, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { renderCalendar, stubCalendar } from "@/test/calendar"
import { json, renderApp, stubApi, testUser } from "@/test/render-app"
import { renderTasks, stubTasks, task } from "@/test/tasks"

const SIDEBAR_STORAGE_KEY = "taskflow.sidebar"

function renderLoggedIn(path: string) {
  stubApi({ "GET /api/v1/users/me": () => json(200, testUser) })
  return renderApp(path, { token: "t" })
}

async function mainNav() {
  return screen.findByRole("navigation", { name: "Main" })
}

/** Pretends the window is a phone: every max-width query up to 767px matches. */
function emulatePhoneViewport() {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: /max-width:\s*767px/.test(query),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList
  )
}

// Screen names and routes verbatim from spec 8.2, in its order, with Canvas
// after Projects (docs/canvas/spec.md 5.1).
const sections: Array<[label: string, href: string]> = [
  ["Dashboard", "/"],
  ["Tasks", "/tasks"],
  ["Projects", "/projects"],
  ["Canvas", "/canvas"],
  ["Calendar", "/calendar"],
  ["Habits", "/habits"],
  ["Analytics", "/analytics"],
  ["AI Assistant", "/assistant"],
  ["Settings", "/settings"],
]

describe("app layout", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    document.documentElement.classList.remove("light", "dark")
  })

  it("links every section from spec 8.2, in its order", async () => {
    renderLoggedIn("/")
    const links = within(await mainNav()).getAllByRole("link")

    expect(links.map((link) => link.textContent)).toEqual(
      sections.map(([label]) => label)
    )
    for (const [label, href] of sections) {
      expect(
        within(screen.getByRole("navigation", { name: "Main" })).getByRole(
          "link",
          { name: label }
        )
      ).toHaveAttribute("href", href)
    }
  })

  it.each([
    ["/", "Dashboard"],
    ["/tasks", "Tasks"],
    ["/tasks/42", "Tasks"],
    ["/projects/7", "Projects"],
    ["/settings", "Settings"],
  ])("marks only the current section on %s", async (path, label) => {
    renderLoggedIn(path)
    // hidden: on /tasks/42 the task panel is open and hides the page behind.
    const nav = await screen.findByRole("navigation", {
      name: "Main",
      hidden: true,
    })

    expect(
      within(nav).getByRole("link", { name: label, hidden: true })
    ).toHaveAttribute("aria-current", "page")
    expect(
      within(nav)
        .getAllByRole("link", { hidden: true })
        .filter((link) => link.hasAttribute("aria-current"))
    ).toHaveLength(1)
  })

  it("moves focus past the navigation with the skip link", async () => {
    const { router } = renderLoggedIn("/tasks")
    await mainNav()

    await userEvent.click(
      screen.getByRole("link", { name: "Skip to main content" })
    )

    const main = document.getElementById("main-content")
    expect(main).toHaveFocus()
    expect(
      within(main!).getByRole("heading", { level: 1, name: "Tasks" })
    ).toBeInTheDocument()
    // The URL stays as it was: no #main-content for the router to see.
    expect(router.state.location.hash).toBe("")
  })

  describe("focus after navigation", () => {
    const mainContent = () => document.getElementById("main-content")

    it("moves to the page after a sidebar link", async () => {
      renderLoggedIn("/")

      await userEvent.click(
        within(await mainNav()).getByRole("link", { name: "Tasks" })
      )

      await screen.findByRole("heading", { level: 1, name: "Tasks" })
      expect(mainContent()).toHaveFocus()
    })

    it("moves to the page after going back in the browser", async () => {
      const { router } = renderLoggedIn("/")
      const tasks = within(await mainNav()).getByRole("link", { name: "Tasks" })
      await userEvent.click(tasks)
      await screen.findByRole("heading", { level: 1, name: "Tasks" })
      tasks.focus()

      await act(() => router.navigate(-1))

      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
      expect(mainContent()).toHaveFocus()
    })

    it("moves to the page after logging in", async () => {
      stubApi({
        "POST /api/v1/auth/login": () =>
          json(200, { access_token: "tok", token_type: "bearer" }),
        "GET /api/v1/users/me": () => json(200, testUser),
      })
      renderApp("/login")
      await userEvent.type(
        await screen.findByLabelText("Email"),
        "ann@example.com"
      )
      await userEvent.type(screen.getByLabelText("Password"), "secret")

      await userEvent.click(screen.getByRole("button", { name: "Log in" }))

      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
      expect(mainContent()).toHaveFocus()
    })

    it("moves to the page after leaving the 404 page", async () => {
      renderLoggedIn("/no-such-page")

      await userEvent.click(
        await screen.findByRole("link", { name: "Go to dashboard" })
      )

      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
      expect(mainContent()).toHaveFocus()
    })

    // Opening /login while logged in redirects into the app: a navigation
    // too, so the page gets focus, as after logging in.
    it("moves to the page after a redirect from the login page", async () => {
      renderLoggedIn("/login")

      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
      expect(mainContent()).toHaveFocus()
    })

    it("stays where it was when the app opens", async () => {
      renderLoggedIn("/tasks")
      await screen.findByRole("heading", { level: 1, name: "Tasks" })

      expect(document.body).toHaveFocus()
    })

    it("stays where it was after a reload", async () => {
      // The browser keeps the entry's history state over a reload, so the
      // router reopens the page with the key it had before, not "default".
      stubApi({ "GET /api/v1/users/me": () => json(200, testUser) })
      renderApp({ pathname: "/tasks", key: "before-reload" }, { token: "t" })
      await screen.findByRole("heading", { level: 1, name: "Tasks" })

      expect(document.body).toHaveFocus()
    })

    it("stays on the link of the section already open", async () => {
      renderLoggedIn("/tasks")
      const tasks = within(await mainNav()).getByRole("link", { name: "Tasks" })

      await userEvent.click(tasks)

      expect(tasks).toHaveFocus()
    })

    it("stays on calendar buttons that change only the query", async () => {
      stubCalendar()
      const { router } = renderCalendar()
      const next = await screen.findByRole(
        "button",
        { name: "Next week" },
        { timeout: 3000 }
      )

      await userEvent.click(next)

      expect(router.state.location.search).toContain("date=2026-12-14")
      expect(next).toHaveFocus()
    })

    it("stays on the calendar view switch, which changes only ?view", async () => {
      stubCalendar()
      const { router } = renderCalendar()
      const day = await screen.findByRole(
        "button",
        { name: "Day" },
        { timeout: 3000 }
      )

      await userEvent.click(day)

      expect(router.state.location.search).toContain("view=day")
      expect(day).toHaveFocus()
    })

    // The task panel opens over the board at /tasks/:taskId: the board is
    // still the page, and the panel manages focus itself.
    it("leaves focus alone when a task opens over the board and closes", async () => {
      stubTasks([task({ id: 5, title: "Buy milk" })])
      const { router } = renderTasks()
      await screen.findByRole("heading", { level: 1, name: "Tasks" })

      await act(() => router.navigate("/tasks/5"))
      expect(mainContent()).not.toHaveFocus()

      await act(() => router.navigate("/tasks"))
      expect(mainContent()).not.toHaveFocus()
    })

    it("moves to the page after a link in the phone navigation", async () => {
      emulatePhoneViewport()
      renderLoggedIn("/")
      await userEvent.click(
        await screen.findByRole("button", { name: "Toggle navigation" })
      )
      const sheet = await screen.findByRole("dialog", { name: "Navigation" })

      await userEvent.click(within(sheet).getByRole("link", { name: "Tasks" }))

      await vi.waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull()
      )
      expect(mainContent()).toHaveFocus()
    })
  })

  describe("on a wide screen", () => {
    it("collapses the sidebar and remembers it", async () => {
      renderLoggedIn("/")
      await mainNav()

      await userEvent.click(
        screen.getByRole("button", { name: "Toggle navigation" })
      )

      expect(document.querySelector('[data-slot="sidebar"]')).toHaveAttribute(
        "data-state",
        "collapsed"
      )
      expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("collapsed")
    })

    it("opens collapsed after it was collapsed before", async () => {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, "collapsed")
      renderLoggedIn("/")
      await mainNav()

      expect(document.querySelector('[data-slot="sidebar"]')).toHaveAttribute(
        "data-state",
        "collapsed"
      )
    })

    it("still works when the browser blocks storage", async () => {
      const blocked = () => {
        throw new DOMException("The operation is insecure.", "SecurityError")
      }
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked)
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked)
      renderLoggedIn("/")
      await mainNav()

      await userEvent.click(
        screen.getByRole("button", { name: "Toggle navigation" })
      )

      expect(document.querySelector('[data-slot="sidebar"]')).toHaveAttribute(
        "data-state",
        "collapsed"
      )
    })
  })

  describe("on a phone", () => {
    it("hides the navigation until the menu button opens it", async () => {
      emulatePhoneViewport()
      renderLoggedIn("/")
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })

      expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull()

      await userEvent.click(
        screen.getByRole("button", { name: "Toggle navigation" })
      )

      const sheet = await screen.findByRole("dialog", { name: "Navigation" })
      expect(
        within(sheet).getByRole("navigation", { name: "Main" })
      ).toBeInTheDocument()
    })

    it("closes the navigation after following a link", async () => {
      emulatePhoneViewport()
      const { router } = renderLoggedIn("/")
      await userEvent.click(
        await screen.findByRole("button", { name: "Toggle navigation" })
      )
      const sheet = await screen.findByRole("dialog", { name: "Navigation" })

      await userEvent.click(within(sheet).getByRole("link", { name: "Tasks" }))

      expect(
        await screen.findByRole("heading", { level: 1, name: "Tasks" })
      ).toBeInTheDocument()
      expect(router.state.location.pathname).toBe("/tasks")
      await vi.waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull()
      )
    })
  })

  describe("on a phone, the navigation also closes", () => {
    async function openSheetOn(path: string) {
      emulatePhoneViewport()
      const app = renderLoggedIn(path)
      await userEvent.click(
        await screen.findByRole("button", { name: "Toggle navigation" })
      )
      const sheet = await screen.findByRole("dialog", { name: "Navigation" })
      return { ...app, sheet }
    }

    async function expectSheetClosed() {
      await vi.waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull()
      )
    }

    it("after the TaskFlow link", async () => {
      const { router, sheet } = await openSheetOn("/tasks")

      await userEvent.click(
        within(sheet).getByRole("link", { name: "TaskFlow" })
      )

      expect(
        await screen.findByRole("heading", { level: 1, name: "Dashboard" })
      ).toBeInTheDocument()
      expect(router.state.location.pathname).toBe("/")
      await expectSheetClosed()
    })

    it("after going back in the browser", async () => {
      emulatePhoneViewport()
      const { router } = renderLoggedIn("/")
      await screen.findByRole("heading", { level: 1, name: "Dashboard" })
      await act(() => router.navigate("/tasks"))
      await userEvent.click(
        screen.getByRole("button", { name: "Toggle navigation" })
      )
      await screen.findByRole("dialog", { name: "Navigation" })

      await act(() => router.navigate(-1))

      expect(router.state.location.pathname).toBe("/")
      await expectSheetClosed()
    })
  })

  describe("account menu", () => {
    async function openAccountMenu() {
      await userEvent.click(
        await screen.findByRole("button", { name: /Account menu/ })
      )
      return screen.findByRole("menu")
    }

    it("shows who is logged in", async () => {
      renderLoggedIn("/")
      const menu = await openAccountMenu()
      expect(within(menu).getByText(testUser.email)).toBeInTheDocument()
    })

    it("switches to the dark theme and remembers it", async () => {
      renderLoggedIn("/")
      const menu = await openAccountMenu()

      await userEvent.click(
        within(menu).getByRole("menuitemradio", { name: "Dark" })
      )

      expect(document.documentElement).toHaveClass("dark")
      expect(localStorage.getItem("theme")).toBe("dark")
    })

    it.each(["Dark", "System"])(
      "closes once a theme is chosen (%s, System being the one in use)",
      async (theme) => {
        // The choice is applied at once, so the menu has nothing left to do (#183).
        renderLoggedIn("/")
        const menu = await openAccountMenu()

        await userEvent.click(
          within(menu).getByRole("menuitemradio", { name: theme })
        )

        await waitFor(() =>
          expect(screen.queryByRole("menu")).not.toBeInTheDocument()
        )
        expect(
          screen.getByRole("button", { name: /Account menu/ })
        ).toHaveFocus()
      }
    )

    it("marks the theme in use", async () => {
      localStorage.setItem("theme", "light")
      renderLoggedIn("/")
      const menu = await openAccountMenu()

      expect(
        within(menu).getByRole("menuitemradio", { name: "Light" })
      ).toBeChecked()
      expect(
        within(menu).getByRole("menuitemradio", { name: "System" })
      ).not.toBeChecked()
    })
  })
})
