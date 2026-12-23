/**
 * Space + the left button pans the canvas under any tool (#408), as in
 * Figma and Miro: watchSpace follows the key, panWithLeft passes the left
 * button's drag on to React Flow's pane. The pan itself is checked in a
 * real browser (Playwright, e2e/canvas.e2e.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  panWithLeft,
  typesSpace,
  watchSpace,
} from "@/features/canvas/space-pan"

const key = (type: "keydown" | "keyup", init: KeyboardEventInit = {}) =>
  new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    key: " ",
    code: "Space",
    ...init,
  })
const press = (type: string, init: MouseEventInit) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, ...init })

describe("typesSpace", () => {
  it("is true where Space types: text fields, text areas, lists and editable text", () => {
    const text = document.createElement("input")
    const search = document.createElement("input")
    search.type = "search"
    const area = document.createElement("textarea")
    const select = document.createElement("select")
    const editable = document.createElement("div")
    editable.setAttribute("contenteditable", "true")
    const inside = document.createElement("span")
    editable.append(inside)
    document.body.append(editable)

    for (const el of [text, search, area, select, editable, inside]) {
      expect(typesSpace(el), el.outerHTML).toBe(true)
    }
    editable.remove()
  })

  it("is false on the canvas, a button, a check box and the page", () => {
    const button = document.createElement("button")
    const box = document.createElement("input")
    box.type = "checkbox"
    const div = document.createElement("div")
    for (const el of [button, box, div, document.body, null]) {
      expect(typesSpace(el)).toBe(false)
    }
  })
})

describe("watchSpace", () => {
  let scope: HTMLDivElement
  let field: HTMLInputElement
  let button: HTMLButtonElement
  let held: boolean[]
  let stop: () => void

  beforeEach(() => {
    scope = document.createElement("div")
    scope.tabIndex = 0
    field = document.createElement("input")
    button = document.createElement("button")
    scope.append(field, button)
    document.body.append(scope)
    held = []
    stop = watchSpace(scope, (h) => held.push(h))
  })

  afterEach(() => {
    stop()
    scope.remove()
  })

  it("holds while Space is down on the canvas, and lets go on its release", () => {
    const down = key("keydown")
    scope.dispatchEvent(down)
    // The page does not scroll.
    expect(down.defaultPrevented).toBe(true)
    // The key's repeats change nothing.
    scope.dispatchEvent(key("keydown", { repeat: true }))
    expect(held).toEqual([true])

    scope.dispatchEvent(key("keyup"))
    expect(held).toEqual([true, false])
  })

  it("holds from the page itself too (nothing focused)", () => {
    document.body.dispatchEvent(key("keydown"))
    expect(held).toEqual([true])
  })

  it("leaves Space to a text field: it types a space", () => {
    const down = key("keydown")
    field.dispatchEvent(down)
    expect(held).toEqual([])
    expect(down.defaultPrevented).toBe(false)
  })

  it("leaves other keys, Space with Ctrl, Alt or Cmd, and keys outside the canvas alone", () => {
    scope.dispatchEvent(key("keydown", { key: "a", code: "KeyA" }))
    scope.dispatchEvent(key("keydown", { ctrlKey: true }))
    scope.dispatchEvent(key("keydown", { altKey: true }))
    scope.dispatchEvent(key("keydown", { metaKey: true }))
    const outside = document.createElement("button")
    document.body.append(outside)
    outside.dispatchEvent(key("keydown"))
    outside.remove()
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    const inDialog = document.createElement("button")
    dialog.append(inDialog)
    scope.append(dialog)
    inDialog.dispatchEvent(key("keydown"))

    expect(held).toEqual([])
  })

  it("holds with the pointer over the canvas, whatever outside it has the focus", () => {
    const outside = document.createElement("button")
    const outsideField = document.createElement("input")
    document.body.append(outside, outsideField)
    scope.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))

    // A text field outside still types.
    outsideField.dispatchEvent(key("keydown"))
    expect(held).toEqual([])
    outside.dispatchEvent(key("keydown"))
    expect(held).toEqual([true])
    outside.dispatchEvent(key("keyup"))

    // The pointer gone off the canvas, or out of the window: no hand.
    outside.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))
    outside.dispatchEvent(key("keydown"))
    scope.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))
    scope.dispatchEvent(
      new PointerEvent("pointerout", { bubbles: true, relatedTarget: null })
    )
    outside.dispatchEvent(key("keydown"))
    expect(held).toEqual([true, false])
    outside.remove()
    outsideField.remove()
  })

  it("lets a focused button keep Space unless the canvas was dragged", () => {
    // A press of Space alone still clicks the button (keyboard use).
    const down = key("keydown")
    button.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    const up = key("keyup")
    button.dispatchEvent(up)
    expect(up.defaultPrevented).toBe(false)
    expect(held).toEqual([true, false])

    // After a drag with Space held, its release clicks nothing.
    button.dispatchEvent(key("keydown"))
    window.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 })
    )
    const after = key("keyup")
    button.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(true)
  })

  it("does not take over a press that started before Space", () => {
    window.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 })
    )
    scope.dispatchEvent(key("keydown"))
    expect(held).toEqual([])

    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
    scope.dispatchEvent(key("keydown"))
    expect(held).toEqual([true])
  })

  it("lets go when the window loses the focus (Alt+Tab), so Space does not stick", () => {
    scope.dispatchEvent(key("keydown"))
    window.dispatchEvent(new FocusEvent("blur"))
    expect(held).toEqual([true, false])
    // The release that comes later, in another window or not at all,
    // changes nothing more.
    scope.dispatchEvent(key("keyup"))
    expect(held).toEqual([true, false])
  })

  it("lets go of the key's release wherever it lands, a text field too", () => {
    scope.dispatchEvent(key("keydown"))
    field.dispatchEvent(key("keyup"))
    expect(held).toEqual([true, false])
  })

  it("does nothing once stopped", () => {
    stop()
    scope.dispatchEvent(key("keydown"))
    expect(held).toEqual([])
  })
})

describe("panWithLeft", () => {
  let flow: HTMLDivElement
  let pane: HTMLDivElement
  let layer: HTMLDivElement
  let got: MouseEvent[]
  let ups: MouseEvent[]
  let grabbing: boolean[]
  let detach: () => void
  const onUp = (event: MouseEvent) => ups.push(event)

  beforeEach(() => {
    flow = document.createElement("div")
    flow.className = "react-flow"
    const renderer = document.createElement("div")
    renderer.className = "react-flow__renderer"
    pane = document.createElement("div")
    pane.className = "react-flow__pane"
    renderer.append(pane)
    layer = document.createElement("div")
    flow.append(renderer, layer)
    document.body.append(flow)
    got = []
    ups = []
    grabbing = []
    pane.addEventListener("mousedown", (event) => got.push(event))
    window.addEventListener("mouseup", onUp, true)
    detach = panWithLeft(layer, (g) => grabbing.push(g))
  })

  afterEach(() => {
    detach()
    window.removeEventListener("mouseup", onUp, true)
    flow.remove()
  })

  it("passes the left press on to the pane as the middle button's, which pans", () => {
    const event = press("mousedown", {
      button: 0,
      buttons: 1,
      clientX: 30,
      clientY: 40,
    })
    layer.dispatchEvent(event)

    expect(got).toHaveLength(1)
    expect([got[0].button, got[0].buttons]).toEqual([1, 4])
    expect([got[0].clientX, got[0].clientY]).toEqual([30, 40])
    expect(got[0].view).toBe(window)
    // No text selected on the way.
    expect(event.defaultPrevented).toBe(true)
    expect(grabbing).toEqual([true])

    window.dispatchEvent(press("mouseup", { button: 0 }))
    expect(grabbing).toEqual([true, false])
  })

  it("keeps the pointer on the layer for the press, so the cursor stays over the panels", () => {
    const captured: number[] = []
    layer.setPointerCapture = (id: number) => void captured.push(id)
    layer.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        pointerId: 7,
      })
    )
    layer.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 2,
        pointerId: 8,
      })
    )
    expect(captured).toEqual([7])
  })

  it("leaves the middle and the right buttons alone", () => {
    layer.dispatchEvent(press("mousedown", { button: 1, buttons: 4 }))
    layer.dispatchEvent(press("mousedown", { button: 2, buttons: 2 }))
    expect(got).toHaveLength(0)
    expect(grabbing).toEqual([])
  })

  it("ends the drag when Space goes up before the button", () => {
    layer.dispatchEvent(press("mousedown", { button: 0, buttons: 1 }))
    ups = []
    detach()
    // d3-zoom follows the drag on the window till a mouseup.
    expect(ups).toHaveLength(1)
    expect(ups[0].view).toBe(window)
    // Taken off once: the afterEach changes nothing more.
    detach = () => {}
  })

  it("sends no mouseup when taken off with no drag going", () => {
    detach()
    expect(ups).toHaveLength(0)
    detach = () => {}
  })
})
