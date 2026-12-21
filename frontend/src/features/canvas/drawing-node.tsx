/**
 * A pencil stroke on the canvas (#224, spec 6.6): an SVG path through the
 * stroke's points, in the box the item keeps around them.
 *
 * Only the line itself takes the pointer: the empty rest of its box lets a
 * click through to what lies under it (canvas-editor.css), so a stroke
 * drawn around cards never hides them. The color is a name: the text's
 * classes (canvas-text-<color>) give its light and dark shade, and the
 * line takes it as currentColor.
 */
import type { Node, NodeProps } from "@xyflow/react"
import { cn } from "cn"
import { memo } from "react"

import { ConnectorHandles } from "@/features/canvas/connector-edge"
import {
  strokePath,
  strokeWidth,
  type DrawingColor,
  type DrawingSize,
} from "@/features/canvas/drawings"

export type DrawingNodeData = {
  points: [number, number][]
  size: DrawingSize
  color: DrawingColor
  /** Touched by the eraser: it goes once the press ends. */
  erasing: boolean
}

export type DrawingNode = Node<DrawingNodeData, "drawing">

export const DrawingCardNode = memo(function DrawingCardNode({
  data,
  selected,
  width,
  height,
}: NodeProps<DrawingNode>) {
  const w = width ?? 1
  const h = height ?? 1
  const path = strokePath(data.points)
  const line = strokeWidth(data.size)
  return (
    <>
      <svg
        data-testid="drawing"
        data-size={data.size}
        data-color={data.color}
        className={cn(
          "canvas-drawing canvas-text block overflow-visible",
          `canvas-text-${data.color}`,
          data.erasing && "opacity-30",
          selected && "canvas-drawing-selected"
        )}
        width={w}
        height={h}
        aria-hidden="true"
      >
        {selected && (
          <rect
            className="canvas-drawing-frame"
            x={0}
            y={0}
            width={w}
            height={h}
          />
        )}
        {/* A wider, unseen line under the stroke: a thin one is easy to pick up. */}
        <path
          className="canvas-drawing-hit"
          d={path}
          strokeWidth={Math.max(line, 12)}
        />
        <path className="canvas-drawing-line" d={path} strokeWidth={line} />
      </svg>
      <ConnectorHandles />
    </>
  )
})
