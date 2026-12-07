import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { PeriodKind } from "@/features/analytics/period"

const KIND_LABELS: Record<PeriodKind, string> = {
  week: "Week",
  month: "Month",
  year: "Year",
}

type AnalyticsToolbarProps = {
  period: PeriodKind
  /** The period shown, e.g. "December 2026"; none until the first load. */
  title?: string
  timezone?: string
  onPeriodChange(period: PeriodKind): void
  /** Undefined until the shown period's days are known (also while the next
   * period loads). */
  onStep?(step: -1 | 1): void
  onCurrent(): void
}

/** The page title, the period shown and the controls that change it. */
export function AnalyticsToolbar({
  period,
  title,
  timezone,
  onPeriodChange,
  onStep,
  onCurrent,
}: AnalyticsToolbarProps) {
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Analytics</h1>
        <p className="text-sm text-muted-foreground">
          {title ? (
            <>
              <span className="font-medium text-foreground">{title}</span>
              {timezone && <> · Days in {timezone}</>}
            </>
          ) : (
            "Loading period…"
          )}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label={`Previous ${period}`}
            disabled={!onStep}
            // A click while the period loads must not drop focus to <body>.
            focusableWhenDisabled
            onClick={() => onStep?.(-1)}
          >
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" onClick={onCurrent}>
            This {period}
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={`Next ${period}`}
            disabled={!onStep}
            focusableWhenDisabled
            onClick={() => onStep?.(1)}
          >
            <ChevronRightIcon />
          </Button>
        </div>
        <ToggleGroup
          variant="outline"
          spacing={0}
          aria-label="Period"
          value={[period]}
          onValueChange={(value: string[]) => {
            // Clicking the pressed item would leave none pressed: keep it.
            const next = value[0] as PeriodKind | undefined
            if (next) onPeriodChange(next)
          }}
        >
          {(Object.keys(KIND_LABELS) as PeriodKind[]).map((kind) => (
            <ToggleGroupItem key={kind} value={kind}>
              {KIND_LABELS[kind]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  )
}
