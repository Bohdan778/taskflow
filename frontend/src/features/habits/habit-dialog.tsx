import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react"

import { Alert, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { formErrorFrom } from "@/features/auth/validation"
import {
  useCreateHabit,
  useDeleteHabit,
  type Habit,
  type HabitCreate,
} from "@/features/habits/api"

// The same limit as HabitCreate in app/modules/habits/schemas.py.
const NAME_MAX = 100

function nameErrorOf(name: string): string | undefined {
  if (!name) return "Enter a name."
  // By characters, as the server counts them: an emoji is one, not two.
  if ([...name].length > NAME_MAX) {
    return `Keep the name to ${NAME_MAX} characters.`
  }
}

type DeleteHabitDialogProps = {
  /** The habit to delete; null while the dialog is closed. */
  habit: Habit | null
  /** Where focus goes once it is deleted: its card is gone. */
  heading: RefObject<HTMLElement | null>
  onClose(): void
  onDeleted(name: string): void
}

/** Asks before a habit and its marks are deleted. */
export function DeleteHabitDialog({
  habit,
  heading,
  onClose,
  onDeleted,
}: DeleteHabitDialogProps) {
  const remove = useDeleteHabit()
  const [error, setError] = useState<string | null>(null)
  const deleted = useRef(false)

  // Reset when the next dialog opens, not when this one closes: finalFocus
  // reads it after that.
  useEffect(() => {
    if (habit) deleted.current = false
  }, [habit])

  function close() {
    setError(null)
    onClose()
  }

  function confirm({ id, name }: Habit) {
    setError(null)
    remove.mutate(id, {
      onSuccess: () => {
        deleted.current = true
        close()
        onDeleted(name)
      },
      onError: (failed) => setError(formErrorFrom(failed)),
    })
  }

  return (
    <AlertDialog
      open={habit !== null}
      onOpenChange={(open) => !open && !remove.isPending && close()}
    >
      <AlertDialogContent
        finalFocus={() => (deleted.current ? heading.current : true)}
      >
        {habit && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete "{habit.name}"?</AlertDialogTitle>
              <AlertDialogDescription>
                Its marks and streaks are deleted too.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error && (
              <Alert variant="destructive">
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Keep habit</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => confirm(habit)}
              >
                {remove.isPending && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                Delete habit
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}

type HabitDialogProps = {
  onClose(): void
  onCreated(name: string): void
}

/** A new habit: its name and, if wanted, a description. */
export function HabitDialog({ onClose, onCreated }: HabitDialogProps) {
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [nameError, setNameError] = useState<string>()
  const [formError, setFormError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const create = useCreateHabit()
  const pending = create.isPending

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    const error = nameErrorOf(name.trim())
    setNameError(error)
    if (error) {
      nameRef.current?.focus()
      return
    }
    // The dialog has no schedule yet: every new habit is daily (#263).
    const body: HabitCreate = {
      name: name.trim(),
      frequency_type: "daily",
      time_of_day: "anytime",
    }
    if (description.trim()) body.description = description.trim()
    create.mutate(body, {
      onSuccess: (habit) => onCreated(habit.name),
      onError: (failed) => setFormError(formErrorFrom(failed)),
    })
  }

  return (
    <Dialog
      open
      // Not while saving: the outcome would be lost with the dialog, and the
      // habit could be sent again.
      onOpenChange={(open) => !open && !pending && onClose()}
    >
      <DialogContent initialFocus={nameRef} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New habit</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FieldGroup>
            {formError && (
              <Alert variant="destructive">
                <AlertTitle>{formError}</AlertTitle>
              </Alert>
            )}
            <Field data-invalid={!!nameError || undefined}>
              <FieldLabel htmlFor="habit-name">Name</FieldLabel>
              <Input
                id="habit-name"
                ref={nameRef}
                value={name}
                autoComplete="off"
                aria-invalid={!!nameError || undefined}
                aria-describedby={nameError ? "habit-name-error" : undefined}
                onChange={(e) => setName(e.target.value)}
              />
              <FieldError id="habit-name-error">{nameError}</FieldError>
            </Field>
            <Field>
              <FieldLabel htmlFor="habit-description">Description</FieldLabel>
              <Textarea
                id="habit-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline" disabled={pending} />
              }
            >
              Cancel
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {pending && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Create habit
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
