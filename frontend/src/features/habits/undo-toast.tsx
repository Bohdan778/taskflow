import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"

/** How long the Undo stays, unless the pointer or focus is on it. */
export const UNDO_MS = 5000

export type Undoable = {
  /** New for every action: the toast starts over, not held. */
  id: number
  /** What was done, e.g. `"Read" done`. */
  text: string
  /** `refocus`: focus was on the toast, which goes now. */
  undo(refocus: boolean): void
}

/**
 * The last thing done, with a way to take it back, at the foot of the
 * screen (#263): marks need no confirmation. It goes after UNDO_MS, or
 * waits while the pointer or focus is on it.
 *
 * The page keeps the live region and says the text there: a region added
 * with its text would not be read. Render it with `key={action?.id}`: a
 * pointer on the Undo it removed never leaves, and the hold would stay.
 */
export function UndoToast({
  action,
  onDismiss,
}: {
  action: Undoable | null
  onDismiss(): void
}) {
  const [held, setHeld] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  useEffect(() => {
    dismiss.current = onDismiss
  })

  useEffect(() => {
    if (!action || held) return
    const timer = setTimeout(() => dismiss.current(), UNDO_MS)
    return () => clearTimeout(timer)
  }, [action, held])

  if (!action) return null
  return (
    // The full-width strip lets the pointer through to the rows under it;
    // only the toast itself takes it, and holds the timer.
    <div
      data-slot="undo-toast"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4"
    >
      <div
        ref={box}
        className="pointer-events-auto flex min-h-12 items-center gap-3 rounded-lg border bg-popover py-2 pr-2 pl-4 text-sm text-popover-foreground shadow-lg"
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)}
        onBlur={() => setHeld(false)}
      >
        <span>{action.text}</span>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11"
          onClick={() => {
            action.undo(box.current?.contains(document.activeElement) ?? false)
            onDismiss()
          }}
        >
          Undo
        </Button>
      </div>
    </div>
  )
}
