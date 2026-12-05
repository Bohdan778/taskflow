import type { CalendarEvent } from "@/features/calendar/api"
import { dayLabel, overlaps, rangeOf, today } from "@/features/calendar/dates"
import { EventChip } from "@/features/calendar/event-chip"
import { cn } from "@/lib/utils"

const SHOWN_PER_DAY = 3
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

type MonthGridProps = {
  days: string[]
  /** Any day of the month shown: days of other months are dimmed. */
  day: string
  tz: string
  events: CalendarEvent[]
  conflictIds?: ReadonlySet<number>
  onCreateOn(day: string): void
  onEdit(event: CalendarEvent): void
  onShowDay(day: string): void
}

/**
 * The month view: whole weeks, Monday first. A cell lists the events that
 * touch that local day (an event across midnight is in both cells), at most
 * three, then a link to the day view for the rest.
 */
export function MonthGrid({
  days,
  day,
  tz,
  events,
  conflictIds,
  onCreateOn,
  onEdit,
  onShowDay,
}: MonthGridProps) {
  const month = day.slice(0, 7)
  const current = today(tz)

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto rounded-lg border">
      <div className="grid min-w-[42rem] grid-cols-7 border-b bg-muted/40">
        {WEEKDAYS.map((name) => (
          <div key={name} className="px-2 py-2 text-center text-sm font-medium">
            {name}
          </div>
        ))}
      </div>
      <div className="grid min-w-[42rem] flex-1 auto-rows-[minmax(7rem,1fr)] grid-cols-7">
        {days.map((cell) => {
          const range = rangeOf([cell], tz)
          const onDay = events.filter((event) => overlaps(event, range))
          const hidden = onDay.length - SHOWN_PER_DAY
          const label = dayLabel(cell, "EEE d MMM")
          return (
            <div
              key={cell}
              role="group"
              aria-label={label}
              className={cn(
                "flex min-w-0 flex-col gap-1 border-r border-b p-1 [&:nth-child(7n)]:border-r-0",
                !cell.startsWith(month) && "bg-muted/30 text-muted-foreground"
              )}
            >
              <button
                type="button"
                aria-label={`New event on ${label}`}
                aria-current={cell === current ? "date" : undefined}
                onClick={() => onCreateOn(cell)}
                className={cn(
                  "flex size-7 items-center justify-center self-end rounded-full text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
                  cell === current &&
                    "bg-primary text-primary-foreground hover:bg-primary/90"
                )}
              >
                {Number(cell.slice(8))}
              </button>
              {onDay.slice(0, SHOWN_PER_DAY).map((event) => (
                <EventChip
                  key={event.id}
                  event={event}
                  tz={tz}
                  conflict={conflictIds?.has(event.id)}
                  onEdit={onEdit}
                />
              ))}
              {hidden > 0 && (
                <button
                  type="button"
                  aria-label={`${hidden} more on ${label}`}
                  onClick={() => onShowDay(cell)}
                  className="rounded-md px-1.5 text-left text-xs font-medium text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  +{hidden} more
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
