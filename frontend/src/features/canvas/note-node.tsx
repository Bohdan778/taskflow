/**
 * Notes and text on the canvas (#222, spec 6.6).
 *
 * A note is a coloured sticker with plain text; a text is a caption
 * without a background, in size S to XL, bold or not. Neither has a set
 * width: the node is as big as its words (a note from 160 to 480 wide, a
 * text up to 640 wide), and React Flow measures it. While the item is
 * edited, a hidden copy of the draft keeps sizing it, and the textarea
 * lies over that copy, so the item grows as the user types.
 *
 * A double click (or Enter, or "Edit" in the bar) edits; Escape, Ctrl+Enter
 * or leaving the field ends the edit and keeps the text. Enter alone makes
 * a new line. The colors are names: canvas-editor.css gives each its light
 * and dark shade.
 */
import type { Node, NodeProps } from "@xyflow/react"
import { cn } from "cn"
import { memo, useRef, useState, type KeyboardEvent } from "react"

import { ConnectorHandles } from "@/features/canvas/connector-edge"
import {
  ITEM_TEXT_MAX,
  NOTE_MAX_WIDTH,
  NOTE_MIN_HEIGHT,
  NOTE_MIN_WIDTH,
  TEXT_MAX_WIDTH,
  TEXT_MIN_WIDTH,
  type NoteColor,
  type TextColor,
  type TextSize,
} from "@/features/canvas/notes"

export type Editable = {
  text: string
  /** The text is being edited. */
  editing: boolean
  /** The text typed, or null when it did not change. */
  onDone(clientId: string, text: string | null): void
}

export type NoteNodeData = Editable & { color: NoteColor }
export type TextNodeData = Editable & {
  size: TextSize
  bold: boolean
  color: TextColor
}

export type NoteNode = Node<NoteNodeData, "note">
export type TextNode = Node<TextNodeData, "text">

const SIZES: Record<TextSize, string> = {
  s: "text-sm",
  m: "text-lg",
  l: "text-2xl",
  xl: "text-4xl",
}

/** A copy of the words that sizes the item; a zero-width space at its end
 * keeps an empty item and a trailing line break a line high. */
function Mirror({ text, hidden }: { text: string; hidden?: boolean }) {
  return (
    <p
      aria-hidden={hidden || undefined}
      className={cn(
        "col-start-1 row-start-1 wrap-break-word whitespace-pre-wrap",
        hidden && "invisible"
      )}
    >
      {text}
      {"\u200b"}
    </p>
  )
}

/**
 * The textarea over a hidden copy of the draft, mounted only while the item
 * is edited, so each edit starts from the saved text.
 */
function Field({
  id,
  text,
  onDone,
  label,
}: Omit<Editable, "editing"> & { id: string; label: string }) {
  const [draft, setDraft] = useState(text)
  // Escape or Ctrl+Enter ended the edit: the blur that follows changes nothing.
  const ended = useRef(false)
  function end() {
    if (ended.current) return
    ended.current = true
    onDone(id, draft === text ? null : draft)
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // The canvas's own keys (Delete takes the item off) stay out.
    event.stopPropagation()
    // A key that ends a character being composed (an IME) is not ours.
    if (event.nativeEvent.isComposing) return
    const finish =
      event.key === "Escape" ||
      (event.key === "Enter" && (event.ctrlKey || event.metaKey))
    if (!finish) return
    event.preventDefault()
    end()
    // The field goes away: focus goes back to the canvas, not the page, so
    // its keys work at once.
    event.currentTarget
      .closest<HTMLElement>(".canvas-editor")
      ?.focus({ preventScroll: true })
  }
  return (
    <>
      <Mirror text={draft} hidden />
      <textarea
        aria-label={label}
        // Asked for by the user (a new item, a double click, Edit).
        autoFocus
        maxLength={ITEM_TEXT_MAX}
        // The hidden copy sizes the item, not the textarea's own 20 columns.
        cols={1}
        rows={1}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        // Switching to another window or tab blurs the field too: the edit
        // goes on there, as the focus comes back to the field.
        onBlur={() => {
          if (document.hasFocus()) end()
        }}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          const length = event.target.value.length
          event.target.setSelectionRange(length, length)
        }}
        className="nodrag nowheel col-start-1 row-start-1 m-0 resize-none overflow-hidden border-0 bg-transparent p-0 [text-align:inherit] [color:inherit] outline-none [font:inherit]"
      />
    </>
  )
}

/**
 * The words of a note, a text or a shape (#223): shown, or being edited.
 * Without a placeholder, an empty item shows no words.
 */
export function Words({
  id,
  text,
  editing,
  onDone,
  label,
  placeholder,
}: Editable & { id: string; label: string; placeholder?: string }) {
  return (
    <div className="grid">
      {editing ? (
        <Field id={id} text={text} onDone={onDone} label={label} />
      ) : text === "" ? (
        placeholder && (
          <p className="canvas-placeholder col-start-1 row-start-1">
            {placeholder}
          </p>
        )
      ) : (
        <Mirror text={text} />
      )}
    </div>
  )
}

export const NoteCardNode = memo(function NoteCardNode({
  id,
  data,
  selected,
}: NodeProps<NoteNode>) {
  return (
    <>
      <div
        role="note"
        data-color={data.color}
        className={cn(
          `canvas-note canvas-note-${data.color} rounded-md p-3 text-sm leading-snug shadow-sm`,
          selected && "ring-2 ring-ring"
        )}
        style={{
          width: "max-content",
          minWidth: NOTE_MIN_WIDTH,
          maxWidth: NOTE_MAX_WIDTH,
          minHeight: NOTE_MIN_HEIGHT,
        }}
      >
        <Words
          id={id}
          text={data.text}
          editing={data.editing}
          onDone={data.onDone}
          label="Note text"
          placeholder="Empty note"
        />
      </div>
      <ConnectorHandles />
    </>
  )
})

export const TextCardNode = memo(function TextCardNode({
  id,
  data,
  selected,
}: NodeProps<TextNode>) {
  return (
    <>
      <div
        data-color={data.color}
        className={cn(
          `canvas-text canvas-text-${data.color} rounded-sm px-1 leading-tight`,
          SIZES[data.size],
          data.bold && "font-bold",
          selected && "ring-2 ring-ring"
        )}
        style={{
          width: "max-content",
          minWidth: TEXT_MIN_WIDTH,
          maxWidth: TEXT_MAX_WIDTH,
        }}
      >
        <Words
          id={id}
          text={data.text}
          editing={data.editing}
          onDone={data.onDone}
          label="Text"
          placeholder="Text"
        />
      </div>
      <ConnectorHandles />
    </>
  )
})
