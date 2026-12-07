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
  /** The period failed to load: no "Loading" text next to the error. */
  failed?: boolean
  onPeriodChange(period: PeriodKind): void
  /** Each undefined (the button disabled) while there is no period to step
   * from, or the step would leave the days the API takes. */
  onPrevious?(): void
  onNext?(): void
  onCurrent(): void
}

/** The page title, the period shown and the controls that change it. */
export function AnalyticsToolbar({
  period,
  title,
  timezone,
  failed = false,
  onPeriodChange,
  onPrevious,
  onNext,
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
          ) : failed ? null : (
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
            disabled={!onPrevious}
            // A click while the period loads must not drop focus to <body>.
            focusableWhenDisabled
            onClick={() => onPrevious?.()}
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
            disabled={!onNext}
            focusableWhenDisabled
            onClick={() => onNext?.()}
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
