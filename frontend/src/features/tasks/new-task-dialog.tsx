import { useId, useRef, useState, type FormEvent } from "react"
import { useNavigate } from "react-router"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useCreateTask } from "@/features/tasks/api"
import { describeError } from "@/lib/api/errors"

/** tasks.title is String(200) on the server. */
const TITLE_MAX = 200

type NewTaskDialogProps = {
  open: boolean
  onOpenChange(open: boolean): void
}

/**
 * New task from anywhere in the app: a title is enough. The task goes to
 * the end of To do, and its details open so the rest can be filled in.
 */
export function NewTaskDialog({ open, onOpenChange }: NewTaskDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <NewTaskForm onDone={() => onOpenChange(false)} />}
    </Dialog>
  )
}

function NewTaskForm({ onDone }: { onDone(): void }) {
  const [title, setTitle] = useState("")
  const create = useCreateTask()
  const navigate = useNavigate()
  const titleRef = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const errorId = useId()
  const trimmed = title.trim()

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!trimmed || create.isPending) return
    create.mutate(
      { title: trimmed, priority: 3 },
      {
        onSuccess: (created) => {
          onDone()
          void navigate(`/tasks/${created.id}`)
        },
      }
    )
  }

  return (
    <DialogContent
      initialFocus={titleRef}
      className="touch-targets sm:max-w-md"
    >
      <form onSubmit={submit} className="grid gap-4">
        {/* Clear of the close button, 44 px on a touch screen. */}
        <DialogHeader className="pointer-coarse:pr-9">
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>
            It goes to To do. Dates, project and priority can be set next.
          </DialogDescription>
        </DialogHeader>
        <Field data-invalid={create.isError || undefined}>
          <FieldLabel htmlFor={titleId}>Title</FieldLabel>
          <Input
            ref={titleRef}
            id={titleId}
            value={title}
            maxLength={TITLE_MAX}
            autoComplete="off"
            aria-invalid={create.isError || undefined}
            aria-describedby={create.isError ? errorId : undefined}
            onChange={(event) => {
              setTitle(event.target.value)
              if (create.isError) create.reset()
            }}
          />
          {create.isError && (
            <FieldError id={errorId}>{describeError(create.error)}</FieldError>
          )}
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" disabled={!trimmed || create.isPending}>
            {create.isPending && (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            )}
            Create
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
