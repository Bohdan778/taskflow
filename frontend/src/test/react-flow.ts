/**
 * SPIKE #213: what React Flow needs from jsdom, which has no layout. Like
 * stubBoardGeometry for the Kanban board: ResizeObserver reports every
 * observed element at once, DOMMatrixReadOnly reads the zoom from the
 * viewport's transform, and an element's size comes from its inline px size
 * (nodes) or a fixed fallback (the pane), so React Flow counts the nodes as measured
 * and shows them. Returns a function that puts the prototypes back.
 */
import { vi } from "vitest"

export function stubReactFlowGeometry({
  width = 1200,
  height = 800,
}: { width?: number; height?: number } = {}) {
  class ResizeObserverStub {
    private readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe(target: Element) {
      this.callback(
        [{ target } as ResizeObserverEntry],
        this as unknown as ResizeObserver
      )
    }
    unobserve() {}
    disconnect() {}
  }
  class DOMMatrixReadOnlyStub {
    m22: number
    constructor(transform?: string) {
      const scale = transform?.match(/scale\(([\d.]+)\)/)?.[1]
      this.m22 = scale === undefined ? 1 : Number(scale)
    }
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub)
  vi.stubGlobal("DOMMatrixReadOnly", DOMMatrixReadOnlyStub)

  /** A size set in px on the element (a node), else the fallback. */
  const px = (value: string, fallback: number) =>
    value.endsWith("px") ? parseFloat(value) : fallback

  const proto = HTMLElement.prototype
  const saved = {
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight"),
    getBBox: (SVGElement.prototype as { getBBox?: unknown }).getBBox,
  }
  Object.defineProperties(proto, {
    offsetWidth: {
      configurable: true,
      get(this: HTMLElement) {
        return px(this.style.width, width)
      },
    },
    offsetHeight: {
      configurable: true,
      get(this: HTMLElement) {
        return px(this.style.height, height)
      },
    },
  })
  Object.assign(SVGElement.prototype, {
    getBBox: () => ({ x: 0, y: 0, width: 0, height: 0 }),
  })

  return function restore() {
    if (saved.offsetWidth)
      Object.defineProperty(proto, "offsetWidth", saved.offsetWidth)
    if (saved.offsetHeight)
      Object.defineProperty(proto, "offsetHeight", saved.offsetHeight)
    Object.assign(SVGElement.prototype, { getBBox: saved.getBBox })
  }
}
