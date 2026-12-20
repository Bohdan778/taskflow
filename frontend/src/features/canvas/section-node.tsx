/**
 * A section on the canvas (#218, spec 6.3): a frame with a name that
 * groups the items lying in it.
 *
 * Only the header takes the pointer: it selects and drags the section
 * (with what it holds, which the editor moves along). The inside lets
 * clicks through to the canvas, so a selection rectangle can start in a
 * section and the cards in it stay easy to reach. The chevron collapses
 * the section to its header with "N items"; a double click on the name or
 * the pencil renames it. Selected and open, the corner handle resizes it.
 */
import {
  NodeResizeControl,
  ResizeControlVariant,
  type Node,
  type NodeProps,
} from "@xyflow/react"
import { cn } from "cn"
import { ChevronDownIcon, ChevronRightIcon, PencilIcon } from "lucide-react"
import { memo, useRef, useState, type KeyboardEvent } from "react"

import { SECTION_HEADER } from "@/features/canvas/sections"
import { SECTION_MIN_HEIGHT, SECTION_MIN_WIDTH } from "@/features/canvas/sync"

/** A section's name is at most this long, as the API checks it. */
export const SECTION_NAME_MAX = 100

export type SectionNodeData = {
  name: string
  collapsed: boolean
  /** Items in it, also in a section of it ("N items" when collapsed). */
  count: number
  /** An item dragged over it would land in it. */
  target: boolean
  /** The name is being edited. */
  editing: boolean
  onEdit(clientId: string): void
  /** A new name, or null when editing was cancelled. */
  onRename(clientId: string, name: string | null): void
  onToggle(clientId: string): void
}

export type SectionNode = Node<SectionNodeData, "section">

function NameField({
  name,
  onDone,
}: {
  name: string
  onDone(name: string | null): void
}) {
  const [draft, setDraft] = useState(name)
  // Enter or Escape ended the edit: the blur that follows changes nothing.
  const ended = useRef(false)
  function end(next: string | null) {
    if (ended.current) return
    ended.current = true
    const trimmed = next?.trim() ?? ""
    onDone(trimmed === "" || trimmed === name ? null : trimmed)
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // The canvas's own keys (Delete takes the section off) stay out.
    event.stopPropagation()
    if (event.key !== "Enter" && event.key !== "Escape") return
    end(event.key === "Enter" ? draft : null)
    // The field goes away: focus goes back to the canvas, not the page, so
    // its keys work at once.
    event.currentTarget
      .closest<HTMLElement>(".canvas-editor")
      ?.focus({ preventScroll: true })
  }
  return (
    <input
      aria-label="Section name"
      // Asked for by the user (a new section, Rename): focus goes here.
      autoFocus
      maxLength={SECTION_NAME_MAX}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => end(draft)}
      onKeyDown={onKeyDown}
      onFocus={(event) => event.target.select()}
      className="nodrag h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    />
  )
}

export const SectionCardNode = memo(function SectionCardNode({
  id,
  data,
  selected,
}: NodeProps<SectionNode>) {
  const { name, collapsed, count, target, editing } = data
  const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon
  return (
    <>
      <section
        aria-label={`Section: ${name}`}
        data-collapsed={collapsed || undefined}
        className={cn(
          "canvas-section flex h-full w-full flex-col rounded-xl border-2 border-dashed border-muted-foreground/40 bg-muted/30",
          collapsed && "border-solid bg-card",
          selected && "border-solid border-ring",
          target && "border-solid border-primary bg-primary/10"
        )}
      >
        <header
          className="canvas-section-header flex shrink-0 items-center gap-1.5 px-2"
          style={{ height: SECTION_HEADER - 4 }}
        >
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? "Expand" : "Collapse"} section: ${name}`}
            title={collapsed ? "Expand" : "Collapse"}
            onClick={() => data.onToggle(id)}
            onDoubleClick={(event) => event.stopPropagation()}
            className="nodrag flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Chevron aria-hidden="true" className="size-4" />
          </button>
          {editing ? (
            <NameField name={name} onDone={(next) => data.onRename(id, next)} />
          ) : (
            <>
              <h3
                className="min-w-0 truncate text-sm font-semibold"
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  data.onEdit(id)
                }}
              >
                {name}
              </h3>
              <button
                type="button"
                aria-label={`Rename section: ${name}`}
                title="Rename"
                onClick={() => data.onEdit(id)}
                onDoubleClick={(event) => event.stopPropagation()}
                className="nodrag flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <PencilIcon aria-hidden="true" className="size-3.5" />
              </button>
            </>
          )}
          {collapsed && (
            <span className="ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground">
              {count === 1 ? "1 item" : `${count} items`}
            </span>
          )}
          {target && !collapsed && (
            <span className="ml-auto shrink-0 text-xs font-medium text-primary">
              Move here
            </span>
          )}
        </header>
      </section>
      {selected && !collapsed && (
        <NodeResizeControl
          variant={ResizeControlVariant.Handle}
          position="bottom-right"
          minWidth={SECTION_MIN_WIDTH}
          minHeight={SECTION_MIN_HEIGHT}
          className="nodrag canvas-section-resize"
        />
      )}
    </>
  )
})
