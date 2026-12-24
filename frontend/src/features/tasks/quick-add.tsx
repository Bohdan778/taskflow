import { PlusIcon } from "lucide-react"
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useCreateTask, type TaskCreate } from "@/features/tasks/api"
import { describeError } from "@/lib/api/errors"

/** tasks.title is String(200) on the server. */
const TITLE_MAX = 200

type QuickAddProps = {
  /** Fields for the new task besides its title, e.g. the filtered project. */
  defaults: Omit<TaskCreate, "title">
  /** Why tasks cannot be added here; shown instead of the button. */
  blocked?: string
}

/**
 * "Add task" at the foot of To do: a title and Enter creates the task and
 * leaves the field open for the next one; Escape or Cancel closes it.
 */
export function QuickAdd({ defaults, blocked }: QuickAddProps) {
  const [open, setOpen] = useState(false)
  // Set when the form closes, so the button that opened it gets the focus.
  const [focusButton, setFocusButton] = useState(false)
  const [title, setTitle] = useState("")
  // Read out once a task is added: the field just empties, so nothing else
  // tells a screen reader user it worked.
  const [announcement, setAnnouncement] = useState("")
  const create = useCreateTask()
  const input = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const errorId = useId()

  // Once blocked (the filter moved to an archived project), the form is
  // forgotten: when Add task comes back it must not take the focus from
  // the filter the user is still in.
  const [wasBlocked, setWasBlocked] = useState(blocked)
  if (blocked !== wasBlocked) {
    setWasBlocked(blocked)
    if (blocked) {
      setOpen(false)
      setTitle("")
      setFocusButton(false)
    }
  }

  function close() {
    setOpen(false)
    setTitle("")
    setFocusButton(true)
    create.reset()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = title.trim()
    if (!trimmed || create.isPending) {
      input.current?.focus()
      return
    }
    create.mutate(
      { ...defaults, title: trimmed },
      {
        onSuccess: (created) => {
          setAnnouncement(`Added "${created.title}" to To do`)
          setTitle("")
          input.current?.focus()
        },
      }
    )
  }

  let content: ReactNode
  if (blocked) {
    content = <p className="px-1 text-sm text-muted-foreground">{blocked}</p>
  } else if (!open) {
    content = (
      <Button
        variant="ghost"
        size="sm"
        className="touch-targets justify-start text-muted-foreground"
        autoFocus={focusButton}
        onClick={() => {
          // An error left from a form closed by a block is not this one's.
          create.reset()
          setOpen(true)
        }}
      >
        <PlusIcon data-icon="inline-start" aria-hidden="true" />
        Add task
      </Button>
    )
  } else {
    content = (
      <form onSubmit={submit} className="flex touch-targets flex-col gap-2">
        <Field data-invalid={create.isError || undefined}>
          <FieldLabel htmlFor={inputId} className="sr-only">
            Task title
          </FieldLabel>
          <Input
            ref={input}
            id={inputId}
            autoFocus
            value={title}
            maxLength={TITLE_MAX}
            placeholder="Task title"
            autoComplete="off"
            aria-invalid={create.isError || undefined}
            aria-describedby={create.isError ? errorId : undefined}
            onChange={(event) => {
              setTitle(event.target.value)
              setAnnouncement("")
              if (create.isError) create.reset()
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") close()
            }}
          />
          {create.isError && (
            <FieldError id={errorId}>{describeError(create.error)}</FieldError>
          )}
        </Field>
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={create.isPending}>
            {create.isPending && (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            )}
            Add
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={close}>
            Cancel
          </Button>
        </div>
      </form>
    )
  }

  return (
    <>
      {content}
      {/* Always there: a live region must exist before its text changes. */}
      <p role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </>
  )
}
