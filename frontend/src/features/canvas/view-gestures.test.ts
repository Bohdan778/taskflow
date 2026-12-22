/**
 * The wheel and the middle button over a tool's layer (#356): they go on to
 * React Flow's pane, which pans and zooms, as they do with the Select tool.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { passViewGestures } from "@/features/canvas/view-gestures"

let flow: HTMLDivElement
let pane: HTMLDivElement
let layer: HTMLDivElement
let got: Event[]
let detach: () => void

beforeEach(() => {
  flow = document.createElement("div")
  flow.className = "react-flow"
  const renderer = document.createElement("div")
  renderer.className = "react-flow__renderer"
  pane = document.createElement("div")
  pane.className = "react-flow__pane"
  renderer.append(pane)
  layer = document.createElement("div")
  const inner = document.createElement("p")
  layer.append(inner)
  flow.append(renderer, layer)
  document.body.append(flow)
  got = []
  for (const type of ["wheel", "mousedown"]) {
    pane.addEventListener(type, (event) => got.push(event))
  }
  detach = passViewGestures(layer)
})

afterEach(() => {
  detach()
  flow.remove()
})

const wheel = (init: WheelEventInit) =>
  new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init })
const press = (init: MouseEventInit) =>
  new MouseEvent("mousedown", { bubbles: true, cancelable: true, ...init })

describe("passViewGestures", () => {
  it("passes the wheel on to the pane with its deltas, keys and point", () => {
    const event = wheel({
      deltaX: 3,
      deltaY: -40,
      deltaMode: 0,
      ctrlKey: true,
      shiftKey: true,
      clientX: 120,
      clientY: 80,
    })
    layer.firstElementChild!.dispatchEvent(event)

    expect(got).toHaveLength(1)
    const passed = got[0] as WheelEvent
    expect(passed.type).toBe("wheel")
    expect(passed.target).toBe(pane)
    expect([passed.deltaX, passed.deltaY, passed.deltaMode]).toEqual([
      3, -40, 0,
    ])
    expect([passed.ctrlKey, passed.shiftKey]).toEqual([true, true])
    expect([passed.clientX, passed.clientY]).toEqual([120, 80])
    // The page itself neither scrolls nor zooms (Ctrl + wheel).
    expect(event.defaultPrevented).toBe(true)
  })

  it("keeps the wheel while the left button draws, so a stroke stays where it was drawn", () => {
    const event = wheel({ deltaY: 40, buttons: 1 })
    layer.dispatchEvent(event)

    expect(got).toHaveLength(0)
    expect(event.defaultPrevented).toBe(true)
  })

  it("keeps the wheel from a left press on the layer to its release, whatever the wheel says of the buttons", () => {
    // Some browsers (and Playwright's Chromium) send the wheel with
    // buttons 0 while the left button is down.
    layer.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 })
    )
    const during = wheel({ deltaY: 40, buttons: 0 })
    layer.dispatchEvent(during)
    layer.dispatchEvent(press({ button: 1, buttons: 4 }))
    expect(got).toHaveLength(0)
    expect(during.defaultPrevented).toBe(true)

    // Released outside the layer (no pointer capture): the window hears it.
    window.dispatchEvent(new PointerEvent("pointerup", { button: 0 }))
    layer.dispatchEvent(wheel({ deltaY: 40 }))
    expect(got).toHaveLength(1)
  })

  it("ends the press on a cancelled pointer too", () => {
    layer.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 })
    )
    layer.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }))
    layer.dispatchEvent(wheel({ deltaY: 40 }))
    expect(got).toHaveLength(1)
  })

  it("passes the middle button's press on to the pane, which pans", () => {
    const event = press({ button: 1, buttons: 4, clientX: 50, clientY: 60 })
    layer.dispatchEvent(event)

    expect(got).toHaveLength(1)
    const passed = got[0] as MouseEvent
    expect(passed.type).toBe("mousedown")
    expect([passed.button, passed.buttons]).toEqual([1, 4])
    expect([passed.clientX, passed.clientY]).toEqual([50, 60])
    // d3-zoom follows the drag on the press's window.
    expect(passed.view).toBe(window)
    // No autoscroll circle on the original press.
    expect(event.defaultPrevented).toBe(true)
  })

  it("leaves the left and the right buttons to the layer and the page", () => {
    const left = press({ button: 0, buttons: 1 })
    const right = press({ button: 2, buttons: 2 })
    layer.dispatchEvent(left)
    layer.dispatchEvent(right)

    expect(got).toHaveLength(0)
    expect(left.defaultPrevented).toBe(false)
    expect(right.defaultPrevented).toBe(false)
  })

  it("passes no middle press on while the left button is down", () => {
    layer.dispatchEvent(press({ button: 1, buttons: 5 }))

    expect(got).toHaveLength(0)
  })

  it("does nothing once detached, or with no pane to pass to", () => {
    detach()
    layer.dispatchEvent(wheel({ deltaY: 40 }))
    expect(got).toHaveLength(0)

    const alone = document.createElement("div")
    document.body.append(alone)
    const off = passViewGestures(alone)
    const event = wheel({ deltaY: 40 })
    alone.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    off()
    alone.remove()
  })
})
