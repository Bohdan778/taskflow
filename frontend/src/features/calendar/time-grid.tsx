import { useEffect, useRef } from "react"

import type { CalendarEvent } from "@/features/calendar/api"
import {
  dayLabel,
  fromLocalInput,
  segmentOn,
  today,
} from "@/features/calendar/dates"
import { EventChip } from "@/features/calendar/event-chip"
import { cn } from "@/lib/utils"

const HOUR_PX = 48
const MIN_EVENT_PX = 22
const HOURS = Array.from({ length: 24 }, (_, h) => h)

function hourLabel(hour: number) {
  return `${String(hour).padStart(2, "0")}:00`
}

type TimeGridProps = {
  days: string[]
  tz: string
  events: CalendarEvent[]
  conflictIds?: ReadonlySet<number>
  /** Hour to scroll to first, e.g. the start of the working day. */
  firstHour: number
  onCreate(start: Date): void
  onEdit(event: CalendarEvent): void
}

/**
 * The day and week views: one column per local day with 24 hour rows.
 * Events sit at their local wall-clock times; one that crosses midnight is
 * drawn in each day it touches. An empty hour is a shortcut for creating an
 * event there (mouse only: the toolbar's New event button is the keyboard
 * path, so the grid does not add 24 tab stops per day).
 */
export function TimeGrid({
  days,
  tz,
  events,
  conflictIds,
  firstHour,
  onCreate,
  onEdit,
}: TimeGridProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const current = today(tz)

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = firstHour * HOUR_PX
  }, [firstHour])

  const columns = {
    gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))`,
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border">
      <div className="grid border-b bg-muted/40" style={columns}>
        <div />
        {days.map((day) => (
          <div
            key={day}
            aria-current={day === current ? "date" : undefined}
            className={cn(
              "truncate px-2 py-2 text-center text-sm font-medium",
              day === current && "text-primary"
            )}
          >
            {dayLabel(day, days.length === 1 ? "EEEE d MMM" : "EEE d")}
          </div>
        ))}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid" style={columns}>
          <div aria-hidden="true">
            {HOURS.map((hour) => (
              <div
                key={hour}
                className="pr-2 text-right text-xs text-muted-foreground"
                style={{ height: HOUR_PX }}
              >
                <span className="relative -top-2">
                  {hour > 0 && hourLabel(hour)}
                </span>
              </div>
            ))}
          </div>
          {days.map((day) => (
            <div
              key={day}
              role="group"
              aria-label={dayLabel(day, "EEE d MMM")}
              className="relative border-l"
            >
              {HOURS.map((hour) => (
                <button
                  key={hour}
                  type="button"
                  tabIndex={-1}
                  aria-label={`New event at ${hourLabel(hour)}, ${dayLabel(day, "EEE d MMM")}`}
                  className="block w-full border-b border-dashed last:border-b-0 hover:bg-accent/50"
                  style={{ height: HOUR_PX }}
                  // The hour on the local clock (not midnight + N hours, which a
                  // DST day would shift).
                  onClick={() =>
                    onCreate(fromLocalInput(`${day}T${hourLabel(hour)}`, tz)!)
                  }
                />
              ))}
              {events.map((event) => {
                const segment = segmentOn(event, day, tz)
                if (!segment) return null
                return (
                  <EventChip
                    key={event.id}
                    event={event}
                    tz={tz}
                    conflict={conflictIds?.has(event.id)}
                    onEdit={onEdit}
                    className="absolute inset-x-1"
                    style={{
                      top: (segment.top / 60) * HOUR_PX,
                      height: Math.max(
                        (segment.height / 60) * HOUR_PX - 2,
                        MIN_EVENT_PX
                      ),
                    }}
                  />
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
