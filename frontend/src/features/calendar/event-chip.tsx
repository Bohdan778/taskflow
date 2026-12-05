import { LinkIcon, TriangleAlertIcon } from "lucide-react"
import type { CSSProperties } from "react"

import type { CalendarEvent } from "@/features/calendar/api"
import { timeOf } from "@/features/calendar/dates"
import { cn } from "@/lib/utils"

/** "Standup, 09:00 – 09:30": the event's own times, also when clipped to a day. */
export function eventLabel(event: CalendarEvent, tz: string) {
  return `${event.title}, ${timeOf(event.start, tz)} – ${timeOf(event.end, tz)}`
}

type EventChipProps = {
  event: CalendarEvent
  tz: string
  /** It overlaps the time being edited: shown by colour, an icon and text. */
  conflict?: boolean
  onEdit(event: CalendarEvent): void
  className?: string
  style?: CSSProperties
}

export function EventChip({
  event,
  tz,
  conflict = false,
  onEdit,
  className,
  style,
}: EventChipProps) {
  return (
    <button
      type="button"
      aria-label={eventLabel(event, tz)}
      aria-describedby={conflict ? "event-conflict-note" : undefined}
      data-conflict={conflict || undefined}
      onClick={() => onEdit(event)}
      style={style}
      className={cn(
        "@container flex min-w-0 items-start gap-1 overflow-hidden rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-left text-xs text-foreground outline-none hover:bg-primary/20 focus-visible:ring-3 focus-visible:ring-ring/50",
        conflict &&
          "border-destructive bg-destructive/10 ring-2 ring-destructive/40 hover:bg-destructive/20",
        className
      )}
    >
      {conflict && (
        <TriangleAlertIcon
          aria-hidden="true"
          className="mt-0.5 size-3 shrink-0 text-destructive"
        />
      )}
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{event.title}</span>
        <span className="truncate text-muted-foreground">
          {timeOf(event.start, tz)} – {timeOf(event.end, tz)}
        </span>
      </span>
      {event.task_id !== null && (
        <LinkIcon
          aria-hidden="true"
          // Hidden in a narrow chip, where the title needs the room.
          className="mt-0.5 ml-auto hidden size-3 shrink-0 text-muted-foreground @[5rem]:block"
        />
      )}
    </button>
  )
}
