import { Panel, useReactFlow, useStore } from "@xyflow/react"
import {
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  type PointerEvent,
} from "react"

import {
  miniMapBox,
  miniMapView,
  type FarLooks,
} from "@/features/canvas/far-view"
import type { Item } from "@/features/canvas/sync"

/** React Flow's minimap size, in pixels. */
const SIZE = { width: 200, height: 150 }

/** The items' two paths: drawn again only when the items change. */
const Items = memo(function Items({
  boxes,
  frames,
}: {
  boxes: string
  frames: string
}) {
  return (
    <>
      <path className="canvas-minimap-boxes" d={boxes} />
      <path className="canvas-minimap-frames" d={frames} />
    </>
  )
})

/**
 * The minimap of a big canvas (#385), in place of React Flow's. That one
 * goes over every node on every frame of a move (its bounds, and a
 * selector for each of 2000 boxes) and draws them again: with it switched
 * off, 2000 items panned at 44 fps instead of 31 at 4x CPU in CI. Here
 * the items are two paths made once (far-view.ts, miniMapView) and only
 * the view's frame follows the move. It also keeps the items that the far
 * view hides while the view moves, where React Flow's left them out.
 *
 * It does what React Flow's does: a drag moves the view and the wheel
 * zooms it. React Flow's minimap classes and colours give it its look in
 * both themes; the frames of sections and strokes are a pixel wide at any
 * scale, and the boxes have no rounded corners.
 */
export const FarMiniMap = memo(function FarMiniMap({
  items,
  looks,
  label,
}: {
  items: readonly Item[]
  looks: FarLooks
  label: string
}) {
  const flow = useReactFlow()
  const shownItems = useDeferredValue(items)
  const shownLooks = useDeferredValue(looks)
  const picture = useMemo(
    () => miniMapView(shownItems, shownLooks.sizeOf),
    [shownItems, shownLooks]
  )
  const tx = useStore((s) => s.transform[0])
  const ty = useStore((s) => s.transform[1])
  const zoom = useStore((s) => s.transform[2])
  const paneWidth = useStore((s) => s.width)
  const paneHeight = useStore((s) => s.height)
  const view = {
    x: -tx / zoom,
    y: -ty / zoom,
    width: paneWidth / zoom,
    height: paneHeight / zoom,
  }
  const box = miniMapBox(picture.bounds, view, SIZE)

  const svg = useRef<SVGSVGElement>(null)
  // The pointer that drags the view, and where it was last.
  const press = useRef<{ id: number; x: number; y: number } | null>(null)
  // The latest box for the handlers, which outlive a render.
  const latest = useRef(box)
  useEffect(() => {
    latest.current = box
  })

  // The wheel zooms the view about its middle, by React Flow's minimap's
  // steps (a pinch on a Mac ten times as fast). A listener of its own:
  // React listens passively and could not keep the page from taking it.
  useEffect(() => {
    const element = svg.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const step = event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002
      const pinch = event.ctrlKey && /Mac/i.test(navigator.platform) ? 10 : 1
      void flow.zoomTo(
        flow.getZoom() * Math.pow(2, -event.deltaY * step * pinch)
      )
    }
    element.addEventListener("wheel", onWheel, { passive: false })
    return () => element.removeEventListener("wheel", onWheel)
  }, [flow])

  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || press.current) return
    // No text selected and no page scroll while dragging.
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }

  // As React Flow's: the view's frame follows the pointer, step by step,
  // by the minimap's scale at each step.
  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const last = press.current
    if (!last || last.id !== event.pointerId) return
    if (event.buttons === 0) {
      press.current = null
      return
    }
    const dx = event.clientX - last.x
    const dy = event.clientY - last.y
    press.current = { ...last, x: event.clientX, y: event.clientY }
    const { x, y, zoom: z } = flow.getViewport()
    const move = latest.current.scale * z
    void flow.setViewport({ x: x - dx * move, y: y - dy * move, zoom: z })
  }

  function onPointerEnd(event: PointerEvent<SVGSVGElement>) {
    if (press.current?.id === event.pointerId) press.current = null
  }

  const outer = `M${box.x - box.width} ${box.y - box.height}h${box.width * 3}v${box.height * 3}h${-box.width * 3}z`
  const frame = `M${view.x} ${view.y}h${view.width}v${view.height}h${-view.width}z`
  return (
    <Panel
      position="bottom-right"
      className="react-flow__minimap !mb-16"
      data-testid="canvas-far-minimap"
    >
      <svg
        ref={svg}
        role="img"
        aria-label={label}
        width={SIZE.width}
        height={SIZE.height}
        viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
        className="react-flow__minimap-svg block cursor-pointer touch-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
      >
        <Items boxes={picture.boxes} frames={picture.frames} />
        <path
          className="react-flow__minimap-mask"
          d={outer + frame}
          fillRule="evenodd"
          pointerEvents="none"
        />
      </svg>
    </Panel>
  )
})
