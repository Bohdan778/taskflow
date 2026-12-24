import type { ThemeParams } from "@/lib/telegram/mini-app"

export type Scheme = "light" | "dark"

type Rgb = [number, number, number]

/**
 * The colours of ours that text on a Telegram background is written in:
 * foreground, muted-foreground and primary of src/index.css (a test compares
 * them). Telegram's own hint and button colours are under 4.5:1.
 */
export const OUR_COLORS: Record<Scheme, string[]> = {
  light: ["#0f172a", "#5b6b7f", "#0f766e"],
  dark: ["#f1f5f9", "#94a3b8", "#2dd4bf"],
}

/**
 * Our red is 4.2:1 on the light grey page of Telegram's own themes; this
 * darker one (Tailwind's red-700) is 5.6:1.
 */
const LIGHT_DESTRUCTIVE = "#b91c1c"

function channels(hex: string): Rgb {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb
}

/** WCAG relative luminance. */
function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((byte) => {
    const v = byte / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

/**
 * Whether Telegram's theme is light or dark, by the rule of its own script;
 * null when it names no background. public/theme-init.js has the same rule
 * for the first paint: keep them in sync.
 */
export function telegramScheme({ bg_color }: ThemeParams): Scheme | null {
  if (!bg_color) return null
  const [r, g, b] = channels(bg_color)
  return Math.sqrt(0.299 * r * r + 0.587 * g * g + 0.114 * b * b) < 120
    ? "dark"
    : "light"
}

/**
 * Telegram's backgrounds as the page's CSS variables. None of them when our
 * text would be hard to read on any one (WCAG AA): then ours stay.
 */
export function telegramSurfaces(params: ThemeParams): Record<string, string> {
  const scheme = telegramScheme(params)
  if (scheme === null) return {}
  const page = params.secondary_bg_color ?? params.bg_color
  const card = params.section_bg_color ?? params.bg_color
  const readable = OUR_COLORS[scheme].every(
    (text) => contrast(text, page) >= 4.5 && contrast(text, card) >= 4.5
  )
  if (!readable) return {}
  return {
    "--background": page,
    "--card": card,
    "--popover": card,
    "--sidebar": card,
    ...(scheme === "light" && { "--destructive": LIGHT_DESTRUCTIVE }),
  }
}
