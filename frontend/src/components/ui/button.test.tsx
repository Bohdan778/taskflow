import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { Button } from "@/components/ui/button"

// jsdom has no Tailwind, so these check the classes that give the look; the
// computed opacity is checked in a browser.
const variants = [
  "default",
  "outline",
  "secondary",
  "ghost",
  "destructive",
  "link",
] as const

describe("Button", () => {
  it("looks disabled when it stays focusable while disabled", () => {
    render(
      <Button disabled focusableWhenDisabled>
        Save
      </Button>
    )

    const button = screen.getByRole("button", { name: "Save" })
    // Base UI sets aria-disabled here, not the disabled attribute, so the
    // disabled: styles do not apply to it.
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute("aria-disabled", "true")
    expect(button).toHaveClass(
      "aria-disabled:opacity-50",
      "aria-disabled:cursor-not-allowed"
    )
  })

  it('marks an enabled focusable button aria-disabled="false"', () => {
    render(<Button focusableWhenDisabled>Save</Button>)

    // Base UI writes aria-disabled="false" here. Tailwind's aria-disabled:
    // matches only "true" (and not-aria-disabled: everything else), so this
    // button keeps the enabled look; a bare aria-disabled would dim it.
    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute(
      "aria-disabled",
      "false"
    )
  })

  it("keeps the focus ring visible on a focusable disabled button", () => {
    render(
      <Button disabled focusableWhenDisabled>
        Save
      </Button>
    )

    // opacity-50 dims the ring too: a full-strength ring then shows like the
    // ring-ring/50 of an enabled button, so keyboard focus stays visible.
    expect(screen.getByRole("button", { name: "Save" })).toHaveClass(
      "aria-disabled:focus-visible:ring-ring"
    )
  })

  it.each(variants)(
    "does not react to hover or a press while aria-disabled (%s)",
    (variant) => {
      render(
        <Button variant={variant} disabled focusableWhenDisabled>
          Save
        </Button>
      )

      // A disabled button gets pointer-events: none and so never shows these;
      // an aria-disabled one keeps pointer events (see below), so each hover
      // and press effect has to skip it.
      const classes = screen
        .getByRole("button", { name: "Save" })
        .className.split(" ")
      const pointerEffects = classes.filter((c) =>
        /(^|:)(hover|active):/.test(c)
      )
      expect(pointerEffects.length).toBeGreaterThan(0)
      for (const effect of pointerEffects) {
        expect(effect).toContain("not-aria-disabled:")
      }
    }
  )

  it("keeps an open secondary trigger's background on hover", () => {
    render(
      <Button variant="secondary" aria-expanded>
        Menu
      </Button>
    )

    // The not-aria-disabled guard makes the hover tint outrank
    // aria-expanded:bg-secondary, so the tint has to skip an open trigger.
    const hoverBackgrounds = screen
      .getByRole("button", { name: "Menu" })
      .className.split(" ")
      .filter((c) => /^hover:.*:bg-/.test(c))
    expect(hoverBackgrounds.length).toBeGreaterThan(0)
    for (const tint of hoverBackgrounds) {
      expect(tint).toContain("not-aria-expanded:")
    }
  })

  it("keeps pointer events on a focusable disabled button", () => {
    render(
      <Button disabled focusableWhenDisabled>
        Save
      </Button>
    )

    // With pointer-events: none a click would land on the element behind the
    // button and move focus to <body>, which focusableWhenDisabled is there
    // to prevent. Only the disabled attribute and the icons may take them
    // away, whatever the spelling (aria-disabled:, data-disabled:, ...).
    const pointerEventsNone = screen
      .getByRole("button", { name: "Save" })
      .className.split(" ")
      .filter((c) => c.includes("pointer-events-none"))
    expect(pointerEventsNone.sort()).toEqual([
      "[&_svg]:pointer-events-none",
      "disabled:pointer-events-none",
    ])
  })
})
