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

/** A press that moves less than this is a click, not a drag (pixels). */
const CLICK = 3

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
 * It does what React Flow's does: a drag moves the view, a click centres
 * it on that point, the wheel zooms it; React Flow's minimap classes give
 * it the same look in both themes.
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
  const press = useRef<{
    x: number
    y: number
    tx: number
    ty: number
    moved: boolean
  } | null>(null)
  // The latest box and zoom for the handlers, which outlive a render.
  const now = useRef({ box, zoom })
  now.current = { box, zoom }

  // The wheel zooms the view about its middle. A listener of its own: React
  // listens passively and could not keep the page from taking the wheel.
  useEffect(() => {
    const element = svg.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const step = event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002
      void flow.zoomTo(now.current.zoom * Math.pow(2, -event.deltaY * step))
    }
    element.addEventListener("wheel", onWheel, { passive: false })
    return () => element.removeEventListener("wheel", onWheel)
  }, [flow])

  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const { x, y } = flow.getViewport()
    press.current = {
      x: event.clientX,
      y: event.clientY,
      tx: x,
      ty: y,
      moved: false,
    }
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const start = press.current
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.moved && Math.hypot(dx, dy) < CLICK) return
    start.moved = true
    // The view's frame follows the pointer: a minimap pixel is `scale`
    // canvas units, a canvas unit `zoom` screen pixels.
    const { box: b, zoom: z } = now.current
    void flow.setViewport({
      x: start.tx - dx * b.scale * z,
      y: start.ty - dy * b.scale * z,
      zoom: z,
    })
  }

  function onPointerUp(event: PointerEvent<SVGSVGElement>) {
    const start = press.current
    press.current = null
    if (!start || start.moved) return
    const rect = event.currentTarget.getBoundingClientRect()
    const { box: b, zoom: z } = now.current
    void flow.setCenter(
      b.x + (event.clientX - rect.left) * b.scale,
      b.y + (event.clientY - rect.top) * b.scale,
      { zoom: z }
    )
  }

  const outer = `M${box.x - box.width} ${box.y - box.height}h${box.width * 3}v${box.height * 3}h${-box.width * 3}z`
  const frame = `M${view.x} ${view.y}h${view.width}v${view.height}h${-view.width}z`
  return (
    <Panel
      position="bottom-right"
      className="react-flow__minimap canvas-far-minimap !mb-16"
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
        onPointerUp={onPointerUp}
        onPointerCancel={() => (press.current = null)}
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
