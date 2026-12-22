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
 * While the left button is down (a stroke or a frame being drawn) the wheel
 * and the middle button move nothing: a layer keeps its points in screen
 * pixels until the press ends, so a view moved under them would put what is
 * drawn somewhere else.
 *
 * The listeners are the DOM's own, not React's: React's wheel listener is
 * passive, and without preventDefault Ctrl + wheel would zoom the page.
 * Returns the function that takes them off.
 */
export function passViewGestures(layer: HTMLElement): () => void {
  const pane = () =>
    layer.closest(".react-flow")?.querySelector(".react-flow__pane") ?? null

  const onWheel = (event: WheelEvent) => {
    if (event.buttons & 1) {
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
    if (event.button !== 1 || event.buttons & 1) return
    const target = pane()
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    target.dispatchEvent(new MouseEvent("mousedown", mouseInit(event)))
  }

  layer.addEventListener("wheel", onWheel, { passive: false })
  layer.addEventListener("mousedown", onMouseDown)
  return () => {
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
