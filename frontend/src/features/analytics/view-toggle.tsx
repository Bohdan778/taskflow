import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export type ChartView = "chart" | "table"

/**
 * Chart or Table for one card: the table carries the same numbers for a
 * screen reader, a colour-blind reader or anyone who wants exact values.
 */
export function ViewToggle({
  label,
  view,
  onViewChange,
}: {
  /** Names the group, e.g. "Completion trend view". */
  label: string
  view: ChartView
  onViewChange(view: ChartView): void
}) {
  return (
    <ToggleGroup
      variant="outline"
      size="sm"
      spacing={0}
      aria-label={label}
      value={[view]}
      onValueChange={(value: string[]) => {
        // Clicking the pressed item would leave none pressed: keep it.
        const next = value[0] as ChartView | undefined
        if (next) onViewChange(next)
      }}
    >
      <ToggleGroupItem value="chart">Chart</ToggleGroupItem>
      <ToggleGroupItem value="table">Table</ToggleGroupItem>
    </ToggleGroup>
  )
}
