import type { Canvas } from "@/features/canvas/api"
import { previewViewBox } from "@/features/canvas/preview"

type PreviewRect = Canvas["preview"][number]

/** One item of the preview, drawn by its kind, in canvas units. */
function PreviewItem({ rect }: { rect: PreviewRect }) {
  const { x, y, width, height } = rect
  const line = { vectorEffect: "non-scaling-stroke" } as const
  switch (rect.kind) {
    case "task": {
      // A card with the accent bar a task card has on the canvas.
      const bar = Math.min(12, width * 0.05)
      return (
        <g>
          <rect
            x={x}
            y={y}
            width={width}
            height={height}
            rx={8}
            className="fill-card stroke-border"
            style={line}
          />
          <rect
            x={x + bar}
            y={y + height * 0.2}
            width={bar}
            height={height * 0.6}
            rx={bar / 2}
            className="fill-primary"
          />
        </g>
      )
    }
    case "note":
      return (
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          rx={6}
          className="fill-amber-300/70 dark:fill-amber-400/50"
        />
      )
    case "section":
      return (
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          rx={12}
          className="fill-muted/60 stroke-border"
          style={line}
        />
      )
    default:
      // Text, shapes and drawings (stage C) as outlines.
      return (
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          rx={4}
          className="fill-none stroke-muted-foreground/60"
          style={line}
        />
      )
  }
}

/**
 * A small picture of where a canvas's items lie, over the dotted ground of
 * the editor. Only decoration: the card says how many items there are.
 */
export function CanvasPreview({ rects }: { rects: PreviewRect[] }) {
  const box = previewViewBox(rects)
  return (
    <div
      aria-hidden="true"
      data-testid="canvas-preview"
      className="h-36 border-b bg-muted/40 bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-size-[16px_16px] dark:bg-muted/20"
    >
      <svg
        className="size-full"
        viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
        preserveAspectRatio="xMidYMid meet"
      >
        {rects.map((rect, index) => (
          <PreviewItem key={index} rect={rect} />
        ))}
      </svg>
    </div>
  )
}
