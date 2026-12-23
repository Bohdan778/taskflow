/**
 * A connector on the canvas (#221, spec 6.7): a line between two items,
 * drawn by React Flow as an edge between their handles, so it follows them
 * when they move. An arrow at the end, at both ends or none; solid or
 * dashed; a named color (canvas-editor.css gives each its light and dark
 * shade); an optional label in the middle.
 *
 * ConnectorHandles are the four points an item offers to start a line
 * from: shown on the selected item, and on every item with the Connector
 * tool (CSS). All are of type source: the canvas connects them loosely, so
 * a line may end on any of them.
 */
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  Position,
  type Edge,
  type EdgeProps,
} from "@xyflow/react"
import { cn } from "cn"
import { memo } from "react"

import type { ConnectorData, Side } from "@/features/canvas/connectors"

export type ConnectorEdge = Edge<{ line: ConnectorData }, "connector">

const POSITION: Record<Side, Position> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
}

export function ConnectorHandles() {
  return (
    <>
      {(Object.keys(POSITION) as Side[]).map((side) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={POSITION[side]}
          className="canvas-handle"
          // For the pointer: the keyboard connects with "Connect to…".
          aria-hidden="true"
        />
      ))}
    </>
  )
}

export const ConnectorEdgeView = memo(function ConnectorEdgeView({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  sourceHandleId,
  targetHandleId,
  data,
  selected,
}: EdgeProps<ConnectorEdge>) {
  const line = data!.line
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  })
  const marker = `canvas-arrow-${id}`
  return (
    <g
      className={cn(
        "canvas-connector",
        `canvas-connector-${line.color}`,
        selected && "is-selected"
      )}
      data-arrows={line.arrows}
      data-line={line.line}
      // The sides it meets its items on, for the tests (#410).
      data-source-side={sourceHandleId ?? undefined}
      data-target-side={targetHandleId ?? undefined}
    >
      <defs>
        <marker
          id={marker}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" className="canvas-connector-arrow" />
        </marker>
      </defs>
      <BaseEdge
        id={id}
        path={path}
        className="canvas-connector-path"
        markerEnd={line.arrows !== "none" ? `url(#${marker})` : undefined}
        markerStart={line.arrows === "both" ? `url(#${marker})` : undefined}
        style={line.line === "dashed" ? { strokeDasharray: "6 5" } : undefined}
        interactionWidth={18}
      />
      {line.label && (
        <EdgeLabelRenderer>
          <div
            className="canvas-connector-label nodrag nopan pointer-events-none absolute max-w-48 truncate rounded-md border bg-card px-1.5 py-0.5 text-xs text-card-foreground shadow-xs"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            {line.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  )
})
