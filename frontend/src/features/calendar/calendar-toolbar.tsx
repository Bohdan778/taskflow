import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { CalendarView } from "@/features/calendar/dates"

const VIEW_LABELS: Record<CalendarView, string> = {
  day: "Day",
  "3day": "3 days",
  week: "Week",
  month: "Month",
}

/** What Previous and Next move by, e.g. "Next 3 days". */
const STEP_UNITS: Record<CalendarView, string> = {
  day: "day",
  "3day": "3 days",
  week: "week",
  month: "month",
}

type CalendarToolbarProps = {
  view: CalendarView
  title: string
  timezone: string
  onViewChange(view: CalendarView): void
  onStep(step: -1 | 1): void
  onToday(): void
  onNewEvent(): void
}

export function CalendarToolbar({
  view,
  title,
  timezone,
  onViewChange,
  onStep,
  onToday,
  onNewEvent,
}: CalendarToolbarProps) {
  const unit = STEP_UNITS[view]
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">Times in {timezone}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label={`Previous ${unit}`}
            onClick={() => onStep(-1)}
          >
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" onClick={onToday}>
            Today
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={`Next ${unit}`}
            onClick={() => onStep(1)}
          >
            <ChevronRightIcon />
          </Button>
        </div>
        <ToggleGroup
          variant="outline"
          spacing={0}
          aria-label="View"
          value={[view]}
          onValueChange={(value: string[]) => {
            // Clicking the pressed item would leave none pressed: keep it.
            const next = value[0] as CalendarView | undefined
            if (next) onViewChange(next)
          }}
        >
          {(Object.keys(VIEW_LABELS) as CalendarView[]).map((v) => (
            <ToggleGroupItem key={v} value={v}>
              {VIEW_LABELS[v]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Button onClick={onNewEvent}>
          <PlusIcon data-icon="inline-start" />
          New event
        </Button>
      </div>
    </div>
  )
}
