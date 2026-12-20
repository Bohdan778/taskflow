import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ThemeProvider } from "@/components/theme-provider"
import { stubReactFlowGeometry } from "@/test/react-flow"

import { CanvasSpikePage, TASK_DRAG_TYPE } from "./canvas-spike-page"

let restore: () => void
beforeEach(() => {
  restore = stubReactFlowGeometry()
})
afterEach(() => restore())

function renderSpike(path = "/canvas-spike?n=12") {
  const router = createMemoryRouter(
    [{ path: "/canvas-spike", element: <CanvasSpikePage /> }],
    { initialEntries: [path] }
  )
  return render(
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>
  )
}

/** jsdom has no DataTransfer; a drag carries this one from start to drop. */
function dataTransfer() {
  const data = new Map<string, string>()
  return {
    get types() {
      return [...data.keys()]
    },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    dropEffect: "none",
    effectAllowed: "all",
  }
}

describe("canvas spike in jsdom", () => {
  it("shows every generated card and both sections", async () => {
    renderSpike()
    expect(
      await screen.findByRole("article", { name: /^Task 12:/ })
    ).toBeInTheDocument()
    expect(screen.getAllByRole("article")).toHaveLength(12)
    expect(
      screen.getByRole("region", { name: "Section Website" })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("region", { name: "Section This week" })
    ).toBeInTheDocument()
  })

  it("adds a panel task with the Add to canvas button", async () => {
    renderSpike()
    const panel = screen.getByRole("complementary", {
      name: "Tasks not on the canvas",
    })
    const item = within(panel)
      .getByText("Book a room for the demo")
      .closest("li")!
    await userEvent.click(
      within(item).getByRole("button", { name: "Add to canvas" })
    )
    expect(
      await screen.findByRole("article", { name: "Book a room for the demo" })
    ).toBeInTheDocument()
    expect(
      within(panel).queryByText("Book a room for the demo")
    ).not.toBeInTheDocument()
  })

  it("adds a panel task dropped on the canvas by HTML5 drag", async () => {
    renderSpike()
    await screen.findByRole("article", { name: /^Task 1:/ })
    const transfer = dataTransfer()
    fireEvent.dragStart(
      screen.getByText("Fix field border contrast").closest("li")!,
      {
        dataTransfer: transfer,
      }
    )
    expect(transfer.types).toEqual([TASK_DRAG_TYPE])
    const pane = document.querySelector(".react-flow")!.parentElement!
    act(() => {
      fireEvent.dragOver(pane, {
        dataTransfer: transfer,
        clientX: 1100,
        clientY: 700,
      })
      fireEvent.drop(pane, {
        dataTransfer: transfer,
        clientX: 1100,
        clientY: 700,
      })
    })
    expect(
      await screen.findByRole("article", { name: "Fix field border contrast" })
    ).toBeInTheDocument()
  })

  it("renders only the visible cards with ?visible=1", async () => {
    renderSpike("/canvas-spike?n=500&visible=1")
    await screen.findByRole("article", { name: /^Task 1:/ })
    const shown = screen.getAllByRole("article").length
    expect(shown).toBeGreaterThan(0)
    expect(shown).toBeLessThan(500)
  })
})
