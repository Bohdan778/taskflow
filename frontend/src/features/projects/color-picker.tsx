import { BanIcon, CheckIcon } from "lucide-react"

import {
  colorName,
  paletteColor,
  PROJECT_COLORS,
} from "@/features/projects/colors"

type Choice = { name: string; value: string | null }

const NO_COLOR: Choice = { name: "No color", value: null }

type ColorPickerProps = {
  /** The radios' name: one group per form. */
  name: string
  /** The id of the label that names the group. */
  labelledBy: string
  /**
   * The color the project has now. One outside the palette stays on offer
   * as "Custom" while other colors are tried, so it can be chosen again.
   */
  original: string | null
  value: string | null
  onChange(value: string | null): void
}

/**
 * A project's color: native radios drawn as swatches, so the arrow keys move
 * between them and a screen reader reads each by name. The chosen color's
 * name shows under them. A stored color outside the palette is offered as
 * "Custom", chosen at first, so saving the form keeps it.
 */
export function ColorPicker({
  name,
  labelledBy,
  original,
  value,
  onChange,
}: ColorPickerProps) {
  const custom =
    original !== null && !paletteColor(original)
      ? { name: "Custom", value: original }
      : null
  const choices: Choice[] = [NO_COLOR, ...PROJECT_COLORS]
  if (custom) choices.push(custom)
  const checked = paletteColor(value)?.value ?? value

  return (
    <div className="flex flex-col gap-2">
      <div
        role="radiogroup"
        aria-labelledby={labelledBy}
        className="flex flex-wrap gap-1"
      >
        {choices.map((choice) => (
          <label
            key={choice.name}
            title={choice.name}
            className="relative flex size-11 cursor-pointer items-center justify-center rounded-full has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
          >
            <input
              type="radio"
              name={name}
              aria-label={choice.name}
              checked={choice.value === checked}
              onChange={() => onChange(choice.value)}
              className="peer sr-only"
            />
            <span
              aria-hidden="true"
              className="flex size-7 items-center justify-center rounded-full border border-border text-muted-foreground ring-offset-2 ring-offset-background peer-checked:ring-2 peer-checked:ring-foreground"
              style={
                choice.value === null
                  ? undefined
                  : { backgroundColor: choice.value }
              }
            >
              {choice.value === null ? (
                <BanIcon className="size-4" />
              ) : (
                choice.value === checked && (
                  <CheckIcon className="size-4 text-white drop-shadow" />
                )
              )}
            </span>
          </label>
        ))}
      </div>
      <p aria-hidden="true" className="text-sm text-muted-foreground">
        {colorName(value)}
      </p>
    </div>
  )
}
