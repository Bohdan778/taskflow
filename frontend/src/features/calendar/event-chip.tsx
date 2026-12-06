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
  /** A short chip: the title and the start time on one line, no vertical padding. */
  compact?: boolean
  /**
   * Lines of text (1rem each) a chip that is not compact has room for: the
   * title wraps over them. Without it the title and the time take one line
   * each, cut short (the month grid).
   */
  lines?: number
  onEdit(event: CalendarEvent): void
  className?: string
  style?: CSSProperties
}

export function EventChip({
  event,
  tz,
  conflict = false,
  compact = false,
  lines,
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
      data-compact={compact || undefined}
      onClick={() => onEdit(event)}
      style={style}
      className={cn(
        "@container flex min-w-0 gap-1 overflow-hidden rounded-md border border-primary/30 bg-primary/10 px-1.5 text-left text-xs text-foreground outline-none hover:bg-primary/20 focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring/50",
        compact ? "items-center" : "items-start py-0.5",
        conflict &&
          "border-destructive bg-destructive/10 ring-2 ring-destructive/40 hover:bg-destructive/20",
        className
      )}
    >
      {conflict && (
        <TriangleAlertIcon
          aria-hidden="true"
          // Hidden in a narrow chip, where the title needs the room: the
          // colour, border and note still say the event overlaps (#123).
          className={cn(
            "hidden size-3 shrink-0 text-destructive @[5rem]:block",
            !compact && "mt-0.5"
          )}
        />
      )}
      {compact ? (
        <span className="flex min-w-0 items-baseline gap-1">
          <span className="truncate font-medium">{event.title}</span>
          {/* A space for the text; the flex gap does the spacing. */}{" "}
          {/* The title comes first: the time shows only when the chip is wide
              enough (6rem of content, about 60 px for the title after the
              time) for a few words of both; the label and position have it. */}
          <span className="hidden shrink-0 text-muted-foreground @[6rem]:block">
            {timeOf(event.start, tz)}
          </span>
        </span>
      ) : lines === undefined ? (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{event.title}</span>
          <span className="truncate text-muted-foreground">
            {timeOf(event.start, tz)} – {timeOf(event.end, tz)}
          </span>
        </span>
      ) : (
        // At most `lines` lines tall: the title wraps over up to all of them
        // (an ellipsis on the last), and the time takes a line the title
        // leaves free or is cut off whole (the label and position have it).
        <span
          className="flex max-h-[calc(var(--lines)*1rem)] min-w-0 flex-col overflow-hidden"
          style={{ "--lines": lines } as CSSProperties}
        >
          {/* shrink-0: the column must cut the time, not squeeze the title. */}
          <span className="line-clamp-(--lines) shrink-0 font-medium wrap-anywhere">
            {event.title}
          </span>
          <span className="shrink-0 truncate text-muted-foreground">
            {timeOf(event.start, tz)} – {timeOf(event.end, tz)}
          </span>
        </span>
      )}
      {event.task_id !== null && (
        <LinkIcon
          aria-hidden="true"
          // Hidden in a narrow chip, where the title needs the room.
          className={cn(
            "ml-auto hidden size-3 shrink-0 text-muted-foreground @[5rem]:block",
            !compact && "mt-0.5"
          )}
        />
      )}
    </button>
  )
}
