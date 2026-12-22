import { useEffect, type RefObject } from "react"

/**
 * While a tool is on (Section, Shape, Pen, Eraser, Connector, Task, Note,
 * Text), its layer lies over React Flow's pane, and the pane's d3-zoom
 * listens on React Flow's renderer, which the layer is not inside: the wheel
 * and the middle button would stop at the layer (#356). These listeners pass
 * them on to the pane, so the view pans on scroll, zooms with Ctrl + wheel
 * (a trackpad's pinch) and pans with the middle button as with the Select
 * tool; the left button stays the tool's.
 *
 * While the left button is down on the layer (a stroke or a frame being
 * drawn) the wheel and the middle button move nothing: a layer keeps its
 * points in screen pixels until the press ends, so a view moved under them
 * would put what is drawn somewhere else. The press is followed from the
 * layer's own pointerdown to the release, not read from the wheel's
 * `buttons` alone: some browsers (and Playwright's Chromium) send the wheel
 * with buttons 0 while the button is down.
 *
 * The listeners are the DOM's own, not React's: React's wheel listener is
 * passive, and without preventDefault Ctrl + wheel would zoom the page.
 * Returns the function that takes them off.
 *
 * Relies on React Flow's DOM (checked with @xyflow/react 12.12): the pane
 * is `.react-flow__pane`, inside `.react-flow__renderer`, where d3-zoom
 * listens; the layers are the renderer's siblings, so what is passed on
 * never comes back through them. The events are sent to the pane itself,
 * so React Flow's `nowheel` and `nopan` classes are not looked for under
 * the pointer: nothing with them may lie over a tool's layer.
 */
export function passViewGestures(layer: HTMLElement): () => void {
  const pane = () =>
    layer.closest(".react-flow")?.querySelector(".react-flow__pane") ?? null

  // The left button went down on the layer and has not come up yet.
  let pressed = false
  const onPress = (event: PointerEvent) => {
    if (event.button === 0) pressed = true
  }
  const onRelease = () => {
    pressed = false
  }
  const drawing = (event: MouseEvent) => pressed || (event.buttons & 1) !== 0

  const onWheel = (event: WheelEvent) => {
    if (drawing(event)) {
      event.preventDefault()
      return
    }
    const target = pane()
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    target.dispatchEvent(
      new WheelEvent("wheel", {
        ...mouseInit(event),
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaZ: event.deltaZ,
        deltaMode: event.deltaMode,
      })
    )
  }

  // Only the middle button: the canvas pans with it (panOnDrag={[1]}); the
  // right one keeps the page's own menu.
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 1 || drawing(event)) return
    const target = pane()
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    target.dispatchEvent(new MouseEvent("mousedown", mouseInit(event)))
  }

  // Capture: the choices over the hint stop the press from bubbling, but
  // a press there is a left press too.
  layer.addEventListener("pointerdown", onPress, true)
  layer.addEventListener("pointercancel", onRelease)
  layer.addEventListener("lostpointercapture", onRelease)
  // A press without pointer capture (Connector on empty space) may end
  // outside the layer.
  window.addEventListener("pointerup", onRelease)
  window.addEventListener("pointercancel", onRelease)
  layer.addEventListener("wheel", onWheel, { passive: false })
  layer.addEventListener("mousedown", onMouseDown)
  return () => {
    layer.removeEventListener("pointerdown", onPress, true)
    layer.removeEventListener("pointercancel", onRelease)
    layer.removeEventListener("lostpointercapture", onRelease)
    window.removeEventListener("pointerup", onRelease)
    window.removeEventListener("pointercancel", onRelease)
    layer.removeEventListener("wheel", onWheel)
    layer.removeEventListener("mousedown", onMouseDown)
  }
}

/** What d3-zoom reads of a mouse event: the point, the buttons, the keys. */
function mouseInit(event: MouseEvent): MouseEventInit {
  return {
    bubbles: true,
    cancelable: true,
    // d3-zoom follows a drag on the press's window.
    view: event.view ?? window,
    clientX: event.clientX,
    clientY: event.clientY,
    screenX: event.screenX,
    screenY: event.screenY,
    button: event.button,
    buttons: event.buttons,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  }
}

/** passViewGestures on a tool's layer for as long as it is shown. */
export function useViewGestures(layer: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = layer.current
    return element ? passViewGestures(element) : undefined
  }, [layer])
}
