/**
 * Less detail far out (#228): below 50 % the pane says so and the cards
 * leave out what nobody can read there, below 25 % also their words. The
 * CSS that acts on it is in canvas-editor.css; a real browser measures the
 * effect (e2e/canvas-perf.perf.ts).
 */
import { fireEvent, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  culls,
  detailAt,
  dotGap,
  FAR_LAYER_ITEMS,
  farWhileMoving,
  KEEP_ALL_ITEMS_UP_TO,
  onlyVisibleAt,
} from "@/features/canvas/zoom-detail"
import { tokenStore } from "@/lib/auth/token-store"
import { canvasItem, renderCanvasEditor, stubCanvasEditor } from "@/test/canvas"
import { stubReactFlowGeometry } from "@/test/react-flow"
import { allowSlowBoardRenders, task } from "@/test/tasks"

allowSlowBoardRenders()

let restore: () => void
beforeEach(() => {
  restore = stubReactFlowGeometry()
})
afterEach(() => {
  restore()
  vi.restoreAllMocks()
  localStorage.clear()
  tokenStore.clearToken("logout")
})

const pane = () => document.querySelector<HTMLElement>(".canvas-editor")!

function openAt(zoom: number) {
  localStorage.setItem(
    "taskflow.canvas-viewport.3",
    JSON.stringify({ x: 0, y: 0, zoom })
  )
  stubCanvasEditor(3, {
    items: [
      canvasItem(1, 1, { x: 40, y: 40 }),
      // Off screen at any of these zooms: the pane is 1200 px wide.
      canvasItem(2, 2, { x: 20_000, y: 40 }),
    ],
    tasks: [task({ id: 1, title: "Design" }), task({ id: 2, title: "Far" })],
  })
  renderCanvasEditor()
  return screen.findByRole("article", { name: "Design" })
}

describe("detailAt", () => {
  it("is full from 50 %, far below it and farthest below 25 %", () => {
    expect(detailAt(1)).toBe("full")
    expect(detailAt(0.5)).toBe("full")
    expect(detailAt(0.49)).toBe("far")
    expect(detailAt(0.25)).toBe("far")
    expect(detailAt(0.24)).toBe("farthest")
    expect(detailAt(0.1)).toBe("farthest")
  })
})

describe("dotGap", () => {
  it("spreads the dots far out, so they stay some pixels apart on screen", () => {
    expect(dotGap("full")).toBe(20)
    expect(dotGap("far")).toBe(40)
    expect(dotGap("farthest")).toBe(120)
    // On screen: at 10 % the dots lie 12 px apart, not 2.
    expect(dotGap(detailAt(0.1)) * 0.1).toBeGreaterThanOrEqual(10)
  })
})

describe("onlyVisibleAt", () => {
  it("puts every item in the page under 25 %, culls again from 30 %", () => {
    expect(onlyVisibleAt(1, true)).toBe(true)
    expect(onlyVisibleAt(0.4, false)).toBe(true)
    expect(onlyVisibleAt(0.3, false)).toBe(true)
    expect(onlyVisibleAt(0.24, true)).toBe(false)
    expect(onlyVisibleAt(0.1, true)).toBe(false)
  })

  it("keeps what it did between 25 and 30 %, so a zoom around 25 % does not flip it", () => {
    expect(onlyVisibleAt(0.27, false)).toBe(false)
    expect(onlyVisibleAt(0.27, true)).toBe(true)
    expect(onlyVisibleAt(0.25, false)).toBe(false)
  })
})

describe("farWhileMoving", () => {
  it("shows the far view under 25 %, the nodes again from 30 %", () => {
    expect(farWhileMoving(0.1, false)).toBe(true)
    expect(farWhileMoving(0.24, false)).toBe(true)
    expect(farWhileMoving(0.3, true)).toBe(false)
    expect(farWhileMoving(1, true)).toBe(false)
  })

  it("keeps what it did between 25 and 30 %", () => {
    expect(farWhileMoving(0.27, true)).toBe(true)
    expect(farWhileMoving(0.27, false)).toBe(false)
  })
})

describe("culls", () => {
  it("keeps all items far out only on a canvas of up to 1000", () => {
    expect(KEEP_ALL_ITEMS_UP_TO).toBe(1000)
    expect(culls(false, 500)).toBe(false)
    expect(culls(false, 1000)).toBe(false)
    // 2000 items put in at once stalled a zoom for over 3 s at 4x CPU.
    expect(culls(false, 1001)).toBe(true)
    expect(culls(true, 10)).toBe(true)
  })
})

describe("the pane's detail", () => {
  it("is not marked at 100 %", async () => {
    await openAt(1)
    expect(pane()).not.toHaveAttribute("data-detail")
  })

  it("is far at 40 % and farthest at 20 %; the card keeps its name", async () => {
    const card = await openAt(0.4)
    expect(pane()).toHaveAttribute("data-detail", "far")
    // Only drawn lighter: the card's buttons are still there for the
    // keyboard and screen readers.
    expect(
      screen.getByRole("button", { name: "Open details: Design" })
    ).toBeInTheDocument()
    expect(card).toBeInTheDocument()
  })

  // #371: with the whole canvas on screen, a pan took items off and put
  // them back on every frame; far out they all stay, near only what is on
  // screen is drawn.
  it("keeps the items off screen in the page only at farthest", async () => {
    await openAt(0.2)
    expect(
      await screen.findByRole("article", { name: "Far" })
    ).toBeInTheDocument()
  })

  it("says a card's hidden parts in words for screen readers", async () => {
    await openAt(0.2)
    const card = await screen.findByRole("article", { name: "Design" })
    expect(card.querySelector(".canvas-card-summary")).toHaveTextContent(
      /^To do, Priority P\d, No project$/
    )
  })

  it("leaves the items off screen out at 40 %", async () => {
    await openAt(0.4)
    expect(screen.queryByRole("article", { name: "Far" })).toBeNull()
  })

  it("follows the zoom: back to full when zoomed in again", async () => {
    await openAt(0.2)
    expect(pane()).toHaveAttribute("data-detail", "farthest")
    await userEvent.click(
      screen.getByRole("button", { name: "Zoom 20%, reset to 100%" })
    )
    await vi.waitFor(() => expect(pane()).not.toHaveAttribute("data-detail"))
  })
})

// #385: on a big canvas a move far out draws the items as a few SVG paths
// and leaves the nodes out of the rendering until it ends.
describe("the far view of a big canvas", () => {
  async function openNotes(count: number, zoom: number) {
    localStorage.setItem(
      "taskflow.canvas-viewport.3",
      JSON.stringify({ x: 0, y: 0, zoom })
    )
    stubCanvasEditor(3, {
      items: Array.from({ length: count }, (_, i) =>
        canvasItem(i + 1, 0, {
          kind: "note",
          task_id: null,
          x: (i % 40) * 200,
          y: Math.floor(i / 40) * 150,
          width: 160,
          height: 96,
          data: { text: `Note ${i + 1}`, color: "yellow" },
        })
      ),
      tasks: [],
    })
    renderCanvasEditor()
    return vi.waitFor(
      () => {
        const node = document.querySelector<HTMLElement>(".react-flow__node")
        expect(node).not.toBeNull()
        return node!
      },
      { timeout: 20_000 }
    )
  }

  const layer = () => screen.queryByTestId("canvas-far-layer")

  it("is drawn far out, for every item in a few paths", async () => {
    await openNotes(FAR_LAYER_ITEMS, 0.2)
    await vi.waitFor(() => expect(layer()).not.toBeNull())
    expect(layer()!.querySelectorAll("path")).toHaveLength(1)
    expect(
      layer()!.querySelector("path")!.getAttribute("d")!.match(/M/g)
    ).toHaveLength(FAR_LAYER_ITEMS)
    // At rest the nodes are what shows, the far view only while moving.
    expect(pane()).not.toHaveAttribute("data-far")
  })

  it("is not made on a smaller canvas", async () => {
    await openNotes(FAR_LAYER_ITEMS - 1, 0.2)
    expect(layer()).toBeNull()
  })

  it("is not made at 40 %", async () => {
    await openNotes(FAR_LAYER_ITEMS, 0.4)
    expect(layer()).toBeNull()
  })

  it("stands in for the nodes while the view moves far out", async () => {
    await openNotes(FAR_LAYER_ITEMS, 0.2)
    const flowPane = document.querySelector(".react-flow__pane")!
    const seen: boolean[] = []
    const watch = new MutationObserver(() =>
      seen.push(pane().hasAttribute("data-far"))
    )
    watch.observe(pane(), { attributeFilter: ["data-far"] })
    for (let i = 0; i < 3; i++) {
      fireEvent.wheel(flowPane, { deltaX: 40, deltaY: 20 })
    }
    await vi.waitFor(() => expect(seen).toEqual([true, false]))
    watch.disconnect()
  })

  it("leaves the nodes for a jump of the view, such as an arrow key's", async () => {
    await openNotes(FAR_LAYER_ITEMS, 0.2)
    const viewport = document.querySelector(".react-flow__viewport")!
    const before = viewport.getAttribute("style")
    const seen: boolean[] = []
    const watch = new MutationObserver(() =>
      seen.push(pane().hasAttribute("data-far"))
    )
    watch.observe(pane(), { attributeFilter: ["data-far"] })
    fireEvent.keyDown(pane(), { key: "ArrowRight" })
    await vi.waitFor(() =>
      expect(viewport.getAttribute("style")).not.toBe(before)
    )
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(seen).toEqual([])
    watch.disconnect()
  })

  it("has a minimap of its own, React Flow's on a smaller canvas", async () => {
    await openNotes(FAR_LAYER_ITEMS, 0.2)
    const minimap = screen.getByTestId("canvas-far-minimap")
    expect(
      minimap.querySelector('svg[role="img"][aria-label="Minimap"]')
    ).not.toBeNull()
    expect(screen.queryByTestId("rf__minimap")).toBeNull()
    // The items in two paths, not one element each.
    expect(minimap.querySelectorAll("path")).toHaveLength(3)
  })

  it("keeps React Flow's minimap on a smaller canvas", async () => {
    await openNotes(10, 0.2)
    expect(await screen.findByTestId("rf__minimap")).toBeInTheDocument()
    expect(screen.queryByTestId("canvas-far-minimap")).toBeNull()
  })

  it("moves the view with a drag on its minimap, zooms it with the wheel", async () => {
    await openNotes(FAR_LAYER_ITEMS, 0.2)
    const viewport = document.querySelector<HTMLElement>(
      ".react-flow__viewport"
    )!
    const at = () => {
      // jsdom writes translate(0px) for translate(0px, 0px).
      const [, x, y = "0", k] = viewport.style.transform.match(
        /translate\((-?[\d.e-]+)px(?:,\s*(-?[\d.e-]+)px)?\)\s*scale\(([\d.e-]+)\)/
      )!
      return { x: Number(x), y: Number(y), zoom: Number(k) }
    }
    const svg = screen
      .getByTestId("canvas-far-minimap")
      .querySelector<SVGSVGElement>("svg")!
    const before = at()
    fireEvent.pointerDown(svg, {
      button: 0,
      buttons: 1,
      pointerId: 1,
      clientX: 100,
      clientY: 75,
    })
    fireEvent.pointerMove(svg, {
      buttons: 1,
      pointerId: 1,
      clientX: 110,
      clientY: 75,
    })
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 110, clientY: 75 })
    // The view's frame moved right with the pointer: the canvas moved left,
    // by the minimap's scale, the same in the direction not dragged.
    await vi.waitFor(() => expect(at().x).toBeLessThan(before.x))
    expect(at().y).toBe(before.y)
    // After the press ends, moving over it does nothing.
    const after = at()
    fireEvent.pointerMove(svg, { buttons: 0, pointerId: 1, clientX: 180 })
    expect(at()).toEqual(after)

    fireEvent.wheel(svg, { deltaY: -100 })
    await vi.waitFor(() => expect(at().zoom).toBeGreaterThan(before.zoom))
  })

  it("leaves the nodes while one of them has the focus", async () => {
    const note = await openNotes(FAR_LAYER_ITEMS, 0.2)
    note.focus()
    expect(document.activeElement).toBe(note)
    const seen: boolean[] = []
    const watch = new MutationObserver(() =>
      seen.push(pane().hasAttribute("data-far"))
    )
    watch.observe(pane(), { attributeFilter: ["data-far"] })
    for (let i = 0; i < 3; i++) {
      fireEvent.wheel(document.querySelector(".react-flow__pane")!, {
        deltaX: 40,
        deltaY: 20,
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(seen).toEqual([])
    watch.disconnect()
  })
})
