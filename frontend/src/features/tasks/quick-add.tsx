import { PlusIcon } from "lucide-react"
import { useId, useRef, useState, type FormEvent } from "react"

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
  const create = useCreateTask()
  const input = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const errorId = useId()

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
        onSuccess: () => {
          setTitle("")
          input.current?.focus()
        },
      }
    )
  }

  if (blocked) {
    return <p className="px-1 text-sm text-muted-foreground">{blocked}</p>
  }

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="justify-start text-muted-foreground"
        autoFocus={focusButton}
        onClick={() => setOpen(true)}
      >
        <PlusIcon data-icon="inline-start" aria-hidden="true" />
        Add task
      </Button>
    )
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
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
