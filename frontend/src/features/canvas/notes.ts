/**
 * Notes and text on the canvas (#222, spec 6.4 and 6.6) as pure functions
 * and constants: the palette by name, the text sizes, what a note's text
 * makes of a task when it is converted, and which lines move to the card.
 *
 * A color is kept by name, not as a hex: canvas-editor.css gives each name
 * its light and its dark shade, so the dark theme never shows the light
 * one's (spec 6.6), as for connectors.
 */
import type { Connector } from "@/features/canvas/connectors"
import type { components } from "@/lib/api"

export type NoteData = components["schemas"]["NoteData"]
export type TextData = components["schemas"]["TextData"]
export type NoteColor = NonNullable<NoteData["color"]>
export type TextColor = NonNullable<TextData["color"]>
export type TextSize = NonNullable<TextData["size"]>

/** A note's or a text's characters, as the API checks them. */
export const ITEM_TEXT_MAX = 2000
/** tasks.title is String(200) on the server (quick-create.ts TITLE_MAX). */
const TITLE_MAX = 200

/** A note's size: as its text makes it, within these (spec 6.6). */
export const NOTE_MIN_WIDTH = 160
export const NOTE_MAX_WIDTH = 480
export const NOTE_MIN_HEIGHT = 96
/** A text's widest line before it wraps. */
export const TEXT_MAX_WIDTH = 640
export const TEXT_MIN_WIDTH = 40
export const TEXT_MIN_HEIGHT = 24

/** The eight colors of a note, by name, yellow first (the default). */
export const NOTE_COLORS: readonly { value: NoteColor; name: string }[] = [
  { value: "yellow", name: "Yellow" },
  { value: "orange", name: "Orange" },
  { value: "red", name: "Red" },
  { value: "pink", name: "Pink" },
  { value: "violet", name: "Violet" },
  { value: "blue", name: "Blue" },
  { value: "green", name: "Green" },
  { value: "gray", name: "Gray" },
]

/** A text's colors: the text's own (default), then the same palette. */
export const TEXT_COLORS: readonly { value: TextColor; name: string }[] = [
  { value: "default", name: "Default" },
  ...NOTE_COLORS,
]

export const TEXT_SIZES: readonly { value: TextSize; name: string }[] = [
  { value: "s", name: "S" },
  { value: "m", name: "M" },
  { value: "l", name: "L" },
  { value: "xl", name: "XL" },
]

export const DEFAULT_NOTE: Required<NoteData> = { text: "", color: "yellow" }
export const DEFAULT_TEXT: Required<TextData> = {
  text: "",
  size: "m",
  bold: false,
  color: "default",
}

const oneOf = <T extends string>(
  list: readonly { value: T }[],
  value: unknown,
  fallback: T
): T => (list.some((c) => c.value === value) ? (value as T) : fallback)

/** A note's data from the server, with anything missing or unknown at its default. */
export function noteData(data: unknown): Required<NoteData> {
  const d = (data ?? {}) as Partial<NoteData>
  return {
    text: typeof d.text === "string" ? d.text : "",
    color: oneOf(NOTE_COLORS, d.color, DEFAULT_NOTE.color),
  }
}

/** A text's data from the server, as noteData. */
export function textData(data: unknown): Required<TextData> {
  const d = (data ?? {}) as Partial<TextData>
  return {
    text: typeof d.text === "string" ? d.text : "",
    size: oneOf(TEXT_SIZES, d.size, DEFAULT_TEXT.size),
    bold: d.bold === true,
    color: oneOf(TEXT_COLORS, d.color, DEFAULT_TEXT.color),
  }
}

/** The first line of a text, for names in the editor ("the note “…”"). */
export function firstLine(text: string, max = 60): string {
  const line = text.trim().split("\n")[0].trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * The task a note becomes with "Convert to task" (spec 6.4): its first
 * line is the title and the other lines the description; a first line over
 * 200 characters is cut for the title, and then the whole text is the
 * description, so nothing is lost. Blank lines around the text do not
 * count. Null for a note with no text: then there is nothing to convert.
 */
export function noteToTask(
  text: string
): { title: string; description: string | null } | null {
  const trimmed = text.trim()
  if (trimmed === "") return null
  const [first, ...rest] = trimmed.split("\n")
  const line = first.trim()
  // Characters as the server counts them (code points), so an emoji is
  // never cut in half.
  const chars = Array.from(line)
  if (chars.length > TITLE_MAX) {
    return {
      title: chars.slice(0, TITLE_MAX).join("").trimEnd(),
      description: trimmed,
    }
  }
  const description = rest.join("\n").trim()
  return { title: line, description: description === "" ? null : description }
}

/**
 * The note's lines made again to the card that takes its place (spec 6.4):
 * the same ends otherwise and the same look, each with a new client_id.
 */
export function convertedLines(
  lines: readonly Connector[],
  note: string,
  card: string,
  newId: () => string = () => crypto.randomUUID()
): { remove: string[]; add: Omit<Connector, "id">[] } {
  const attached = lines.filter((l) => l.source === note || l.target === note)
  return {
    remove: attached.map((l) => l.clientId),
    add: attached.map((l) => ({
      clientId: newId(),
      source: l.source === note ? card : l.source,
      target: l.target === note ? card : l.target,
      data: l.data,
    })),
  }
}
