import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"

import { ColorPicker } from "@/features/projects/color-picker"

function Picker({
  initial,
  onChange = () => {},
}: {
  initial: string | null
  onChange?(value: string | null): void
}) {
  // The stored color is what the picker started from.
  const [value, setValue] = useState(initial)
  return (
    <>
      <span id="color-label">Color</span>
      <ColorPicker
        name="color"
        labelledBy="color-label"
        original={initial}
        value={value}
        onChange={(next) => {
          setValue(next)
          onChange(next)
        }}
      />
    </>
  )
}

describe("ColorPicker", () => {
  it("is a radio group named by its label, No color first", () => {
    render(<Picker initial={null} />)
    const group = screen.getByRole("radiogroup", { name: "Color" })
    const radios = screen.getAllByRole("radio")
    expect(group).toContainElement(radios[0])
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "No color",
      "Blue",
      "Green",
      "Amber",
      "Red",
      "Violet",
      "Pink",
      "Teal",
      "Slate",
    ])
    expect(screen.getByRole("radio", { name: "No color" })).toBeChecked()
  })

  it("picks a palette color", async () => {
    const onChange = vi.fn()
    render(<Picker initial={null} onChange={onChange} />)
    await userEvent.click(screen.getByRole("radio", { name: "Green" }))
    expect(onChange).toHaveBeenLastCalledWith("#22c55e")
    expect(screen.getByRole("radio", { name: "Green" })).toBeChecked()
  })

  it("picks No color", async () => {
    const onChange = vi.fn()
    render(<Picker initial="#3b82f6" onChange={onChange} />)
    expect(screen.getByRole("radio", { name: "Blue" })).toBeChecked()
    await userEvent.click(screen.getByRole("radio", { name: "No color" }))
    expect(onChange).toHaveBeenLastCalledWith(null)
  })

  it("keeps a color from outside the palette as Custom", () => {
    render(<Picker initial="#123456" />)
    const custom = screen.getByRole("radio", { name: "Custom" })
    expect(custom).toBeChecked()
    expect(screen.getAllByRole("radio")).toHaveLength(10)
  })

  it("shows the chosen color's name, not only the color", async () => {
    render(<Picker initial={null} />)
    await userEvent.click(screen.getByRole("radio", { name: "Teal" }))
    expect(screen.getByText("Teal", { selector: "p" })).toBeVisible()
  })

  it("moves between colors with the arrow keys", async () => {
    const onChange = vi.fn()
    render(<Picker initial="#3b82f6" onChange={onChange} />)
    screen.getByRole("radio", { name: "Blue" }).focus()
    await userEvent.keyboard("{ArrowRight}")
    expect(screen.getByRole("radio", { name: "Green" })).toHaveFocus()
    expect(onChange).toHaveBeenLastCalledWith("#22c55e")
  })

  it("keeps Custom on offer after trying another color", async () => {
    const onChange = vi.fn()
    render(<Picker initial="#123456" onChange={onChange} />)
    await userEvent.click(screen.getByRole("radio", { name: "Green" }))
    expect(screen.getByRole("radio", { name: "Custom" })).not.toBeChecked()
    await userEvent.click(screen.getByRole("radio", { name: "Custom" }))
    expect(onChange).toHaveBeenLastCalledWith("#123456")
    expect(screen.getByRole("radio", { name: "Custom" })).toBeChecked()
  })

  it("lets the arrow keys leave Custom and come back to it", async () => {
    const onChange = vi.fn()
    render(<Picker initial="#123456" onChange={onChange} />)
    screen.getByRole("radio", { name: "Custom" }).focus()
    await userEvent.keyboard("{ArrowLeft}")
    expect(screen.getByRole("radio", { name: "Slate" })).toBeChecked()
    await userEvent.keyboard("{ArrowRight}")
    expect(screen.getByRole("radio", { name: "Custom" })).toBeChecked()
    expect(onChange).toHaveBeenLastCalledWith("#123456")
  })
})
