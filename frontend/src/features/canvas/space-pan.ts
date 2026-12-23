import { useEffect, useState, type RefObject } from "react"

/**
 * Space + the left button pans the canvas under any tool (#408), as in
 * Figma and Miro. While Space is held the editor lays a hand over the
 * canvas (above the tools' layers and the items, under React Flow's
 * panels): the left button drags the view there, and nothing under it is
 * drawn, erased, selected or moved. React Flow's own Space key
 * (panActivationKeyCode) is off: it pans only on the empty pane, and a
 * press on a card would still move the card.
 */

/** Input types where Space presses or toggles, not types. */
const PRESSED_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
])

const isSpace = (event: KeyboardEvent) =>
  event.code === "Space" || event.key === " "

const elementOf = (target: EventTarget | null): Element | null =>
  target instanceof Element ? target : null

/**
 * Whether Space on this element types (a text field, a text area, a
 * list, editable text): there it keeps its own meaning and no hand comes.
 */
export function typesSpace(target: EventTarget | null): boolean {
  const element = elementOf(target)
  if (element instanceof HTMLElement && element.isContentEditable) return true
  const field = element?.closest(
    'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
  )
  if (!field) return false
  if (field instanceof HTMLInputElement) return !PRESSED_INPUTS.has(field.type)
  return true
}

/**
 * Whether Space on this element presses it (a button, a check box): its
 * key down is left as it is, and only a release after a drag is stopped.
 */
function pressedBySpace(target: EventTarget | null): boolean {
  return !!elementOf(target)?.closest("button, summary, input")
}

/**
 * Follows Space for the canvas `scope`: `onHeld(true)` when it goes down
 * there (the canvas, an item, the tool bar, or the page with nothing
 * focused) or with the pointer over the canvas, whatever has the focus
 * (a button in the Tasks panel, a link in the header), as in Figma and
 * Miro; `onHeld(false)` when it comes up or the window loses the
 * focus (Alt+Tab: its release would never come). Space in a text field
 * or in a dialog over the canvas, with Ctrl, Alt or Cmd, or while the left
 * button is already down (a stroke being drawn) is left alone.
 *
 * The page does not scroll on it. A focused button keeps its Space: it is
 * still pressed by Space alone, but not when the key comes up after a drag
 * of the canvas. Listens on the window in the capture phase, so a handler
 * that stops the key on its way changes nothing. Returns the function
 * that takes the listeners off.
 */
export function watchSpace(
  scope: HTMLElement,
  onHeld: (held: boolean) => void
): () => void {
  let held = false
  // The left button was pressed while Space was held: the canvas was
  // dragged (the hand takes every press then).
  let panned = false
  // The left button is down (followed on the window).
  let button = false
  // The pointer is over the canvas (its last move was there).
  let over = false

  const inScope = (target: EventTarget | null) => {
    if (target === document.body || target === document.documentElement) {
      return true
    }
    const element = elementOf(target)
    if (!element) return false
    if (element.closest('[role="dialog"], [role="alertdialog"]')) return false
    return over || scope.contains(element)
  }

  const letGo = () => {
    if (!held) return
    held = false
    onHeld(false)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isSpace(event)) return
    if (held) {
      // The key's repeats: no scrolling either.
      if (!pressedBySpace(event.target)) event.preventDefault()
      return
    }
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
    if (!inScope(event.target) || typesSpace(event.target) || button) return
    if (!pressedBySpace(event.target)) event.preventDefault()
    held = true
    panned = false
    onHeld(true)
  }

  const onKeyUp = (event: KeyboardEvent) => {
    if (!isSpace(event) || !held) return
    // A focused button would be pressed by the release.
    if (panned) event.preventDefault()
    letGo()
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    button = true
    if (held) panned = true
  }
  const onPointerUp = () => {
    button = false
  }
  // A release outside the window comes to no listener here: the next move
  // with no button down says so.
  const onPointerMove = (event: PointerEvent) => {
    if ((event.buttons & 1) === 0) button = false
    over = event.target instanceof Node && scope.contains(event.target)
  }
  // Out of the window.
  const onPointerOut = (event: PointerEvent) => {
    if (event.relatedTarget === null) over = false
  }
  const onBlur = () => {
    button = false
    letGo()
  }
  const onHidden = () => {
    if (document.visibilityState === "hidden") onBlur()
  }

  window.addEventListener("keydown", onKeyDown, true)
  window.addEventListener("keyup", onKeyUp, true)
  window.addEventListener("pointerdown", onPointerDown, true)
  window.addEventListener("pointerup", onPointerUp, true)
  window.addEventListener("pointercancel", onPointerUp, true)
  window.addEventListener("pointermove", onPointerMove, {
    capture: true,
    passive: true,
  })
  window.addEventListener("pointerout", onPointerOut, true)
  window.addEventListener("blur", onBlur)
  document.addEventListener("visibilitychange", onHidden)
  return () => {
    window.removeEventListener("keydown", onKeyDown, true)
    window.removeEventListener("keyup", onKeyUp, true)
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("pointerup", onPointerUp, true)
    window.removeEventListener("pointercancel", onPointerUp, true)
    window.removeEventListener("pointermove", onPointerMove, true)
    window.removeEventListener("pointerout", onPointerOut, true)
    window.removeEventListener("blur", onBlur)
    document.removeEventListener("visibilitychange", onHidden)
  }
}

/** Whether Space is held for the canvas `scope` (watchSpace), while `on`. */
export function useSpaceHeld(
  scope: RefObject<HTMLElement | null>,
  on: boolean
): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    const element = scope.current
    if (!on || !element) return
    const stop = watchSpace(element, setHeld)
    return () => {
      stop()
      setHeld(false)
    }
  }, [scope, on])
  return held
}

/**
 * The hand's press: the left button on `layer` goes on to React Flow's
 * pane as the middle button's, which pans the view (panOnDrag={[1]});
 * d3-zoom then follows the drag on the window. `onGrabbing` says when the
 * drag starts and ends, for the cursor. Taken off mid-drag (Space came up
 * before the button) it ends the drag with a mouseup on the window, so
 * the view stops following the pointer, and the press goes on to nothing:
 * the layers under it start a stroke or a frame only on a press. The
 * pointer is captured on `layer` for the press, so the `grabbing` cursor
 * stays over the panels and off the canvas too.
 * Returns the function that takes it off.
 *
 * Relies on React Flow's DOM as passViewGestures does (view-gestures.ts).
 */
export function panWithLeft(
  layer: HTMLElement,
  onGrabbing: (grabbing: boolean) => void
): () => void {
  let dragging = false
  const pane = () =>
    layer.closest(".react-flow")?.querySelector(".react-flow__pane") ?? null

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    const target = pane()
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    target.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        view: event.view ?? window,
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
        button: 1,
        buttons: 4,
      })
    )
    dragging = true
    onGrabbing(true)
  }
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    try {
      layer.setPointerCapture?.(event.pointerId)
    } catch {
      // A pointer the browser no longer knows: the cursor alone is lost.
    }
  }
  const onMouseUp = (event: MouseEvent) => {
    if (!dragging || event.button !== 0) return
    dragging = false
    onGrabbing(false)
  }

  layer.addEventListener("pointerdown", onPointerDown)
  layer.addEventListener("mousedown", onMouseDown)
  window.addEventListener("mouseup", onMouseUp, true)
  return () => {
    layer.removeEventListener("pointerdown", onPointerDown)
    layer.removeEventListener("mousedown", onMouseDown)
    window.removeEventListener("mouseup", onMouseUp, true)
    if (!dragging) return
    dragging = false
    window.dispatchEvent(
      new MouseEvent("mouseup", {
        bubbles: true,
        cancelable: true,
        view: window,
        button: 1,
      })
    )
  }
}
