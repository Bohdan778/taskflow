import { act, cleanup, render, waitFor } from "@testing-library/react"
import { createMemoryRouter, Outlet, RouterProvider } from "react-router"
import { afterEach, describe, expect, it } from "vitest"

import { DocumentTitle, PageTitle } from "@/app/document-title"
import { NAV_ITEMS, SETTINGS_ITEM } from "@/app/nav-items"
import { json, renderApp, stubApi, testUser } from "@/test/render-app"

function renderAt(path: string, { loggedIn }: { loggedIn: boolean }) {
  stubApi({ "GET /api/v1/users/me": () => json(200, testUser) })
  return renderApp(path, loggedIn ? { token: "t" } : {})
}

async function expectTitle(title: string) {
  await waitFor(() => expect(document.title).toBe(title))
}

afterEach(() => {
  // jsdom keeps the document for the whole file: start every test blank, so
  // a title left by the previous test cannot pass for this one's.
  document.title = ""
})

describe("tab title", () => {
  it.each([
    ["/", "Dashboard"],
    ["/tasks", "Tasks"],
    ["/tasks/42", "Tasks"],
    ["/projects", "Projects"],
    ["/projects/7", "Project details"],
    ["/canvas", "Canvas"],
    ["/calendar", "Calendar"],
    ["/habits", "Habits"],
    ["/analytics", "Analytics"],
    ["/assistant", "AI Assistant"],
    ["/settings", "Settings"],
    ["/settings/google-calendar/callback", "Google Calendar"],
  ])("names the page on %s", async (path, title) => {
    renderAt(path, { loggedIn: true })

    await expectTitle(`${title} · TaskFlow`)
  })

  it.each([
    ["/login", "Login"],
    ["/register", "Register"],
    ["/no-such-page", "Page not found"],
  ])("names the page on %s when logged out", async (path, title) => {
    renderAt(path, { loggedIn: false })

    await expectTitle(`${title} · TaskFlow`)
  })

  it("names each section as the sidebar does", async () => {
    for (const { to, label } of [...NAV_ITEMS, SETTINGS_ITEM]) {
      renderAt(to, { loggedIn: true })
      await expectTitle(`${label} · TaskFlow`)
      cleanup()
      document.title = ""
    }
  })

  it("follows the user to the next page", async () => {
    const { router } = renderAt("/", { loggedIn: true })
    await expectTitle("Dashboard · TaskFlow")

    await act(() => router.navigate("/tasks"))

    await expectTitle("Tasks · TaskFlow")
  })

  it("takes the deepest route's title over its parents'", async () => {
    const router = createMemoryRouter(
      [
        {
          element: (
            <>
              <DocumentTitle />
              <Outlet />
            </>
          ),
          handle: { title: "Section" },
          children: [
            { path: "/page", element: null, handle: { title: "Page" } },
            { path: "/untitled", element: null },
          ],
        },
      ],
      { initialEntries: ["/page"] }
    )
    render(<RouterProvider router={router} />)
    await expectTitle("Page · TaskFlow")

    // A child without a title falls back to the nearest parent with one.
    await act(() => router.navigate("/untitled"))

    await expectTitle("Section · TaskFlow")
  })

  it("takes a page's own title while the page shows it", async () => {
    const router = createMemoryRouter(
      [
        {
          element: (
            <>
              <DocumentTitle />
              <Outlet />
            </>
          ),
          children: [
            { path: "/list", element: null, handle: { title: "Tasks" } },
            {
              path: "/list/5",
              element: <PageTitle title="Buy milk" />,
              handle: { title: "Tasks" },
            },
          ],
        },
      ],
      { initialEntries: ["/list/5"] }
    )
    render(<RouterProvider router={router} />)
    await expectTitle("Buy milk · TaskFlow")

    await act(() => router.navigate("/list"))

    await expectTitle("Tasks · TaskFlow")
  })
})
