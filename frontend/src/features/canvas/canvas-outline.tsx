/**
 * The Outline (#226, spec 6.10): the canvas as a list, sections with what
 * they hold, then lines. It is the canvas for screen readers and a quick
 * way to find something on a big one: a click (or Enter) on a line of it
 * shows that item in the middle of the view, selected and focused.
 */
import {
  ImageIcon,
  SplineIcon,
  SquareDashedIcon,
  SquareIcon,
  SquarePlusIcon,
  StickyNoteIcon,
  TypeIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react"
import { memo, useEffect, useId, useMemo, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { filterOutline, type OutlineEntry } from "@/features/canvas/outline"
import type { Item } from "@/features/canvas/sync"

/** How the Outline names an item: its kind, its words, a detail. */
export type OutlineName = { kind: string; text: string; detail?: string }

const ICONS: Record<Item["kind"], LucideIcon> = {
  task: SquarePlusIcon,
  section: SquareDashedIcon,
  note: StickyNoteIcon,
  text: TypeIcon,
  shape: SquareIcon,
  drawing: ImageIcon,
}

/**
 * Memoised: the editor draws again on every pointer move of a drag, and an
 * open Outline of 2000 items must not draw again with it.
 */
export const CanvasOutline = memo(function CanvasOutline({
  outline,
  lines,
  nameOf,
  onGo,
  onClose,
}: {
  outline: readonly OutlineEntry[]
  /** The lines, in Tab order, with their names. */
  lines: readonly { clientId: string; name: string }[]
  nameOf(item: Item): OutlineName
  onGo(clientId: string): void
  onClose(): void
}) {
  const titleId = useId()
  const [query, setQuery] = useState("")
  const words = query.trim().toLowerCase()
  const [shown, found] = useMemo(() => {
    if (!words) return [outline, 0]
    let found = 0
    const shown = filterOutline(outline, (item) => {
      const { kind, text, detail } = nameOf(item)
      const match = `${kind} ${text} ${detail ?? ""}`
        .toLowerCase()
        .includes(words)
      if (match) found++
      return match
    })
    return [shown, found]
  }, [outline, nameOf, words])
  const shownLines = words
    ? lines.filter((l) => `line ${l.name}`.toLowerCase().includes(words))
    : lines
  const count = countOf(outline)
  /** What matches the search itself, not the sections around it. */
  const matches = found + shownLines.length
  const search = useRef<HTMLInputElement>(null)
  // Opened, the Outline takes the focus: its search first.
  useEffect(() => search.current?.focus(), [])
  return (
    <aside
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          onClose()
        }
      }}
      className="flex w-72 shrink-0 flex-col border-l bg-card"
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <h2 id={titleId} className="text-sm font-semibold">
          Outline
        </h2>
        <span className="text-xs text-muted-foreground">
          {count === 1 ? "1 item" : `${count} items`}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          className="ml-auto"
          aria-label="Close outline"
          title="Close outline"
          onClick={onClose}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="p-2">
        <Input
          ref={search}
          type="search"
          aria-label="Find on the canvas"
          placeholder="Find on the canvas"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-8"
        />
      </div>
      <p role="status" className="sr-only">
        {words ? (matches === 1 ? "1 match" : `${matches} matches`) : ""}
      </p>
      <nav
        aria-label="Canvas outline"
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 text-sm"
      >
        {count === 0 ? (
          <p className="px-2 py-1 text-muted-foreground">
            Nothing on the canvas yet.
          </p>
        ) : shown.length === 0 && shownLines.length === 0 ? (
          <p className="px-2 py-1 text-muted-foreground">Nothing matches.</p>
        ) : (
          <>
            {shown.length > 0 && (
              <Entries entries={shown} nameOf={nameOf} onGo={onGo} />
            )}
            {shownLines.length > 0 && (
              <>
                <h3 className="mt-3 px-2 py-1 text-xs font-medium text-muted-foreground">
                  Lines
                </h3>
                <ul aria-label="Lines" className="flex flex-col">
                  {shownLines.map((line) => (
                    <li key={line.clientId}>
                      <EntryButton
                        Icon={SplineIcon}
                        kind="Line"
                        text={line.name}
                        onClick={() => onGo(line.clientId)}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </nav>
    </aside>
  )
})

function Entries({
  entries,
  nameOf,
  onGo,
  nested = false,
}: {
  entries: readonly OutlineEntry[]
  nameOf(item: Item): OutlineName
  onGo(clientId: string): void
  nested?: boolean
}) {
  return (
    <ul
      className={
        nested ? "ml-3 flex flex-col border-l pl-1.5" : "flex flex-col"
      }
    >
      {entries.map(({ item, children }) => {
        const { kind, text, detail } = nameOf(item)
        return (
          <li key={item.clientId}>
            <EntryButton
              Icon={ICONS[item.kind]}
              kind={kind}
              text={text}
              detail={detail}
              onClick={() => onGo(item.clientId)}
            />
            {children.length > 0 && (
              <Entries entries={children} nameOf={nameOf} onGo={onGo} nested />
            )}
          </li>
        )
      })}
    </ul>
  )
}

function EntryButton({
  Icon,
  kind,
  text,
  detail,
  onClick,
}: {
  Icon: LucideIcon
  kind: string
  text: string
  detail?: string
  onClick(): void
}) {
  return (
    <button
      type="button"
      aria-label={`${kind}: ${text}${detail ? `, ${detail}` : ""}`}
      className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
      onClick={onClick}
    >
      <Icon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      {detail && (
        <span className="shrink-0 text-xs text-muted-foreground">{detail}</span>
      )}
    </button>
  )
}

function countOf(entries: readonly OutlineEntry[]): number {
  return entries.reduce((n, e) => n + 1 + countOf(e.children), 0)
}
