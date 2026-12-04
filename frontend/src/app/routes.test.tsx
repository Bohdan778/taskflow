import { render, screen } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router"
import { describe, expect, it } from "vitest"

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
})
