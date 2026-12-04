import { render, screen } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { routes } from "@/app/routes"

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<RouterProvider router={router} />)
}

// Screen names verbatim from spec 8.2.
const screens: Array<[path: string, heading: string]> = [
  ["/login", "Login"],
  ["/register", "Register"],
  ["/", "Dashboard"],
  ["/tasks", "Tasks"],
  ["/tasks/42", "Task details"],
  ["/projects", "Projects"],
  ["/projects/7", "Project details"],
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

  it.each(screens)("%s renders the %s screen", async (path, heading) => {
    renderAt(path)
    expect(
      await screen.findByRole("heading", { level: 1, name: heading })
    ).toBeInTheDocument()
  })

  it("passes the task id from a deep link to the page", async () => {
    renderAt("/tasks/42")
    expect(await screen.findByText(/#42/)).toBeInTheDocument()
  })

  it("passes the project id from a deep link to the page", async () => {
    renderAt("/projects/7")
    expect(await screen.findByText(/#7/)).toBeInTheDocument()
  })

  it("shows a not-found page for an unknown URL", async () => {
    renderAt("/nope")
    expect(
      await screen.findByRole("heading", { level: 1, name: "Page not found" })
    ).toBeInTheDocument()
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

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Something went wrong",
      })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("link", { name: "Go to dashboard" })
    ).toBeInTheDocument()
    expect(screen.queryByText(/Unexpected Application Error/)).toBeNull()
  })
})
