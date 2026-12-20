import type { ReactNode } from "react"

import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { Canvas } from "@/features/canvas/api"
import { CanvasPreview } from "@/features/canvas/canvas-preview"
import { editedLabel, itemsLabel } from "@/features/canvas/edited"

type CanvasCardProps = {
  canvas: Canvas
  /** The user's timezone, for when it was edited. */
  tz: string
  /** The time the labels count from; the page renews it every minute. */
  now: Date
  /** The canvas's menu, next to its name. */
  actions?: ReactNode
}

/**
 * A canvas in the list: its preview, name, item count and when it was last
 * changed. The name becomes a link to the editor with #217.
 */
export function CanvasCard({ canvas, tz, now, actions }: CanvasCardProps) {
  return (
    <Card className="h-full gap-3 pt-0">
      <CanvasPreview rects={canvas.preview} />
      <CardHeader>
        <CardTitle className="truncate font-semibold">{canvas.name}</CardTitle>
        {actions && <CardAction>{actions}</CardAction>}
      </CardHeader>
      <CardContent className="flex flex-col gap-1 text-sm text-muted-foreground">
        {canvas.description && (
          <p className="line-clamp-2">{canvas.description}</p>
        )}
        <p>
          {itemsLabel(canvas.items_count)} ·{" "}
          {editedLabel(canvas.updated_at, tz, now)}
        </p>
      </CardContent>
    </Card>
  )
}
