import { useEffect, useRef, type CSSProperties } from "react"

import type { CalendarEvent } from "@/features/calendar/api"
import {
  dayLabel,
  fromLocalInput,
  segmentOn,
  today,
} from "@/features/calendar/dates"
import { EventChip } from "@/features/calendar/event-chip"
import { layoutDay, type DaySegment } from "@/features/calendar/layout"
import { cn } from "@/lib/utils"

const HOUR_PX = 48
// The least height of a chip: one text-xs line, with no vertical padding.
const MIN_EVENT_PX = 18
// Below this a chip cannot fit two text-xs lines (2 x 16 px) with its
// padding (4 px) and border (2 px), so it shows its title and start time on
// one line.
const COMPACT_BELOW_PX = 38
// A text-xs line, and what a chip that is not compact spends around its
// text: a 1 px border and 2 px of padding above and below.
const LINE_PX = 16
const CHIP_CHROME_PX = 6

/** Whole lines of text a chip of `height` px has room for. */
function linesIn(height: number) {
  return Math.floor((height - CHIP_CHROME_PX) / LINE_PX)
}

/**
 * Where a chip sits across its day: `--column` of `--columns` (set inline).
 * The columns share the width inside 4 px side insets (as inset-x-1 would
 * give), 2 px apart: a slot is (width - 6 px) / columns, a chip is a slot less
 * the 2 px gap, and the last gap falls into the right inset.
 */
const CHIP_PLACE =
  "absolute left-[calc(4px+var(--column)*(100%-6px)/var(--columns))] w-[calc((100%-6px)/var(--columns)-2px)]"

const HOURS = Array.from({ length: 24 }, (_, h) => h)

function hourLabel(hour: number) {
  return `${String(hour).padStart(2, "0")}:00`
}

/** The chips of one day, in pixels, with the column each takes beside the others. */
function placeDay(events: CalendarEvent[], day: string, tz: string) {
  const segments = events.flatMap((event) => {
    const segment = segmentOn(event, day, tz)
    return segment ? [{ event, segment }] : []
  })
  const layout = layoutDay(
    segments.map(({ event, segment }): DaySegment => ({
      id: event.id,
      ...segment,
    })),
    (MIN_EVENT_PX / HOUR_PX) * 60
  )
  return segments.map(({ event, segment }) => {
    const { column, columns, offset } = layout.get(event.id)!
    // A chip pushed below the one before it starts `offset` lower, so it is
    // as much shorter and still ends at its time.
    return {
      event,
      top: ((segment.top + offset) / 60) * HOUR_PX,
      height: Math.max(
        ((segment.height - offset) / 60) * HOUR_PX - 2,
        MIN_EVENT_PX
      ),
      column,
      columns,
    }
  })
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
    // A little above the row, so its hour label (drawn over the line) shows.
    if (scroller.current) {
      scroller.current.scrollTop = Math.max(firstHour * HOUR_PX - 12, 0)
    }
  }, [firstHour])

  const columns = {
    gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))`,
  }

  return (
    // A fixed height, so the hours scroll inside the grid (and can start at
    // the working day) while the toolbar stays in view.
    <div className="flex h-[max(24rem,calc(100svh-13rem))] flex-col overflow-hidden rounded-lg border">
      {/* The same scrollbar gutter as the hours below keeps the columns aligned. */}
      <div
        className="grid [scrollbar-gutter:stable] overflow-y-hidden border-b bg-muted/40"
        style={columns}
      >
        <div />
        {days.map((day) => (
          <div
            key={day}
            aria-current={day === current ? "date" : undefined}
            className="flex justify-center px-0.5 py-2 sm:px-2"
          >
            <span
              className={cn(
                "truncate rounded-md px-2 text-sm font-medium",
                day === current && "bg-primary text-primary-foreground"
              )}
            >
              {days.length === 1 ? (
                dayLabel(day, "EEEE d MMM")
              ) : (
                // Two lines on a narrow screen, so "Mon" and "30" both fit.
                <span className="flex flex-col items-center sm:flex-row sm:gap-1">
                  <span className="text-xs sm:text-sm">
                    {dayLabel(day, "EEE")}
                  </span>
                  <span>{dayLabel(day, "d")}</span>
                </span>
              )}
            </span>
          </div>
        ))}
      </div>
      <div
        ref={scroller}
        className="min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto"
      >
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
          {days.map((day) => {
            const placed = placeDay(events, day, tz)
            return (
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
                {placed.map(({ event, top, height, column, columns }) => (
                  <EventChip
                    key={event.id}
                    event={event}
                    tz={tz}
                    conflict={conflictIds?.has(event.id)}
                    compact={height < COMPACT_BELOW_PX}
                    lines={
                      height < COMPACT_BELOW_PX ? undefined : linesIn(height)
                    }
                    onEdit={onEdit}
                    className={CHIP_PLACE}
                    style={
                      {
                        top,
                        height,
                        "--column": column,
                        "--columns": columns,
                      } as CSSProperties
                    }
                  />
                ))}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
