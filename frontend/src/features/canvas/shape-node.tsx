/**
 * A shape on the canvas (#223, spec 6.6): a rectangle, a rounded
 * rectangle, an ellipse or a diamond, drawn as SVG at the size the user
 * gave it, with a fill, a border and text inside.
 *
 * Unlike a note, a shape is not sized by its words: the text is centered in
 * the largest box the shape holds whole (shapes.ts textInset) and what does
 * not fit is cut off (while it is edited, it scrolls). A double click (or Enter, or "Edit" in the bar) edits
 * the text with the notes' field. Selected, the handle at the bottom right
 * corner resizes it; the editor keeps the live size and saves the end one.
 * The colors are names: canvas-editor.css gives each its light and dark
 * shade.
 */
import {
  NodeResizeControl,
  ResizeControlVariant,
  type Node,
  type NodeProps,
} from "@xyflow/react"
import { cn } from "cn"
import { memo } from "react"

import { ConnectorHandles } from "@/features/canvas/connector-edge"
import { Words, type Editable } from "@/features/canvas/note-node"
import {
  SHAPE_HEIGHT,
  SHAPE_MIN_SIZE,
  SHAPE_WIDTH,
  shapeName,
  textInset,
  type ShapeBorder,
  type ShapeFill,
  type ShapeKind,
} from "@/features/canvas/shapes"

export type ShapeNodeData = Editable & {
  shape: ShapeKind
  fill: ShapeFill
  border: ShapeBorder
}

export type ShapeNode = Node<ShapeNodeData, "shape">

/** The border's width: the outline lies inside the item's box. */
const STROKE = 2

/** The outline of a shape `width` by `height`, inside its box. */
function Outline({
  shape,
  width,
  height,
  className,
}: {
  shape: ShapeKind
  width: number
  height: number
  className: string
}) {
  const h = STROKE / 2
  const w = Math.max(width - STROKE, 0)
  const t = Math.max(height - STROKE, 0)
  switch (shape) {
    case "ellipse":
      return (
        <ellipse
          className={className}
          cx={width / 2}
          cy={height / 2}
          rx={w / 2}
          ry={t / 2}
        />
      )
    case "diamond":
      return (
        <polygon
          className={className}
          points={`${width / 2},${h} ${width - h},${height / 2} ${width / 2},${height - h} ${h},${height / 2}`}
        />
      )
    default: {
      const radius =
        shape === "rounded" ? Math.min(16, width / 4, height / 4) : 2
      return (
        <rect
          className={className}
          x={h}
          y={h}
          width={w}
          height={t}
          rx={radius}
        />
      )
    }
  }
}

export const ShapeCardNode = memo(function ShapeCardNode({
  id,
  data,
  selected,
  width,
  height,
}: NodeProps<ShapeNode>) {
  const w = width ?? SHAPE_WIDTH
  const h = height ?? SHAPE_HEIGHT
  const inset = textInset(data.shape)
  return (
    <>
      <div
        data-shape={data.shape}
        data-fill={data.fill}
        data-border={data.border}
        className={cn(
          "canvas-shape relative rounded-sm",
          data.fill === "none" ? "canvas-shape-plain" : "canvas-shape-filled",
          selected && "outline-2 outline-offset-2 outline-ring"
        )}
        style={{ width: w, height: h }}
      >
        <svg
          aria-hidden="true"
          className="absolute inset-0 overflow-visible"
          width={w}
          height={h}
        >
          <Outline
            shape={data.shape}
            width={w}
            height={h}
            className={cn(
              `canvas-shape-fill-${data.fill} canvas-shape-border-${data.border}`
            )}
          />
        </svg>
        <div
          data-testid="shape-text"
          className={cn(
            "canvas-shape-text absolute flex items-center justify-center p-2 text-center text-sm leading-snug",
            // While typing, a text longer than the shape scrolls, so the
            // caret stays in view; shown, it is cut at the shape's edge.
            data.editing ? "nowheel overflow-auto" : "overflow-hidden"
          )}
          style={{
            left: `${inset.x * 100}%`,
            right: `${inset.x * 100}%`,
            top: `${inset.y * 100}%`,
            bottom: `${inset.y * 100}%`,
          }}
        >
          <div className="max-h-full min-w-0 flex-1">
            <Words
              id={id}
              text={data.text}
              editing={data.editing}
              onDone={data.onDone}
              label={`Text of the ${shapeName(data.shape)}`}
            />
          </div>
        </div>
      </div>
      <ConnectorHandles />
      {selected && !data.editing && (
        <NodeResizeControl
          variant={ResizeControlVariant.Handle}
          position="bottom-right"
          minWidth={SHAPE_MIN_SIZE}
          minHeight={SHAPE_MIN_SIZE}
          className="nodrag canvas-resize-handle"
        />
      )}
    </>
  )
})
