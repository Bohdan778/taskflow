/**
 * Quick Create's field (#220, spec 6.4): a card-sized box on the canvas
 * where the new task's card will go, with a field for its title.
 *
 * Enter creates the task (the editor does the POST and adds the card);
 * Escape cancels. While the task is being created the field waits; if that
 * fails it stays open with the text and the error, so nothing typed is
 * lost, and Enter tries again. Leaving an empty field closes it; one with
 * text stays open until Enter or Escape.
 */
import { FolderIcon } from "lucide-react"
import { useEffect, useId, useRef, useState, type FormEvent } from "react"

import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { quickTitle, TITLE_MAX } from "@/features/canvas/quick-create"
import type { Rect } from "@/features/canvas/sections"
import type { Project } from "@/features/tasks/api"
import { describeError } from "@/lib/api/errors"

export function QuickCreateField({
  rect,
  project,
  onSubmit,
  onCancel,
}: {
  /** Where the card will go, in canvas coordinates. */
  rect: Rect
  /** The project the task will be made in, or null for none. */
  project: Project | null
  /** Creates the task and its card; rejects when that fails. */
  onSubmit(title: string): Promise<void>
  onCancel(): void
}) {
  const [text, setText] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const hintId = useId()
  const inputId = useId()

  // Opened somewhere else while open: the field moves there with its text,
  // and takes the focus again.
  useEffect(() => {
    input.current?.focus({ preventScroll: true })
  }, [rect.x, rect.y])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const title = quickTitle(text)
    if (title === null || pending) {
      input.current?.focus()
      return
    }
    setPending(true)
    setError(null)
    try {
      await onSubmit(title)
    } catch (reason) {
      setPending(false)
      setError(describeError(reason))
      input.current?.focus()
    }
  }

  return (
    <form
      onSubmit={submit}
      aria-label="New task"
      // In canvas coordinates, above every card; it takes the pointer and
      // text selection that the viewport layer turns off.
      className="nodrag nopan nowheel pointer-events-auto absolute flex flex-col gap-1.5 rounded-xl border-2 border-primary bg-card p-2 text-card-foreground shadow-md select-text"
      style={{
        transform: `translate(${rect.x}px, ${rect.y}px)`,
        width: rect.width,
        minHeight: rect.height,
        zIndex: 100000,
      }}
    >
      <label htmlFor={inputId} className="sr-only">
        New task title
      </label>
      <Input
        ref={input}
        id={inputId}
        autoFocus
        value={text}
        maxLength={TITLE_MAX}
        placeholder="Task title"
        autoComplete="off"
        // Kept enabled while waiting, so the focus and the text stay put.
        readOnly={pending}
        aria-busy={pending || undefined}
        aria-invalid={error !== null || undefined}
        aria-describedby={error !== null ? `${errorId} ${hintId}` : hintId}
        onChange={(event) => {
          setText(event.target.value)
          if (error !== null) setError(null)
        }}
        onKeyDown={(event) => {
          // The canvas's own keys stay out of the field.
          event.stopPropagation()
          if (event.key === "Escape" && !pending) {
            event.preventDefault()
            onCancel()
          }
        }}
        onBlur={() => {
          if (!pending && text.trim() === "") onCancel()
        }}
      />
      {error !== null && (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          Could not create the task: {error} Press Enter to try again.
        </p>
      )}
      <p
        id={hintId}
        className="flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        {pending ? (
          <>
            <Spinner aria-hidden="true" className="size-3.5" />
            Creating…
          </>
        ) : (
          <>
            {project && (
              <FolderIcon
                aria-hidden="true"
                className="size-3.5 shrink-0"
                style={project.color ? { color: project.color } : undefined}
              />
            )}
            <span className="min-w-0 truncate">
              {project ? `In ${project.name}. ` : ""}Enter to create, Esc to
              cancel.
            </span>
          </>
        )}
      </p>
    </form>
  )
}
