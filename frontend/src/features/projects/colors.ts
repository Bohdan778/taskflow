/**
 * The colors a project can be given. A color is stored as its hex (the API
 * takes any string up to 32 characters), and every one has a name, so a
 * project's color is never shown by color alone.
 */
export const PROJECT_COLORS = [
  { name: "Blue", value: "#3b82f6" },
  { name: "Green", value: "#22c55e" },
  { name: "Amber", value: "#f59e0b" },
  { name: "Red", value: "#ef4444" },
  { name: "Violet", value: "#8b5cf6" },
  { name: "Pink", value: "#ec4899" },
  { name: "Teal", value: "#14b8a6" },
  { name: "Slate", value: "#64748b" },
] as const

/** The palette entry for a stored color, if it is one of them. */
export function paletteColor(value: string | null) {
  if (value === null) return undefined
  const hex = value.toLowerCase()
  return PROJECT_COLORS.find((color) => color.value === hex)
}

/**
 * The name to show for a stored color. One set through the API outside the
 * palette is "Custom": it is kept as it is, not mapped to a near color.
 */
export function colorName(value: string | null): string {
  if (value === null) return "No color"
  return paletteColor(value)?.name ?? "Custom"
}
