import { TriangleAlertIcon } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { Link } from "react-router"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import {
  toCalendarEvent,
  useConflicts,
  useDeleteEvent,
  useSaveEvent,
  useTaskOptions,
  type CalendarEvent,
  type EventUpdate,
  type ScheduleEvent,
} from "@/features/calendar/api"
import {
  dayLabel,
  fromLocalInput,
  toLocalInput,
  type Interval,
} from "@/features/calendar/dates"
import { eventLabel } from "@/features/calendar/event-chip"
import { formErrorFrom } from "@/features/auth/validation"
import { ApiError } from "@/lib/api"
import { descriptionError } from "@/lib/limits"

const TITLE_MAX = 200 // schedule_events.title is String(200)
const DEFAULT_LENGTH_MS = 3600_000

export type EventDialogMode =
  { kind: "create"; start: Date } | { kind: "edit"; event: CalendarEvent }

type Values = {
  title: string
  start: string
  end: string
  description: string
  taskId: string // "" = no task
}
type FieldName = "title" | "description" | "start" | "end" | "task"
type Errors = Partial<Record<FieldName, string>>

function initialValues(mode: EventDialogMode, tz: string): Values {
  if (mode.kind === "edit") {
    const { event } = mode
    return {
      title: event.title,
      start: toLocalInput(event.start, tz),
      end: toLocalInput(event.end, tz),
      description: event.description ?? "",
      taskId: event.task_id === null ? "" : String(event.task_id),
    }
  }
  const end = new Date(mode.start.getTime() + DEFAULT_LENGTH_MS)
  return {
    title: "",
    start: toLocalInput(mode.start, tz),
    end: toLocalInput(end, tz),
    description: "",
    taskId: "",
  }
}

function validate(values: Values, tz: string): Errors {
  const errors: Errors = {}
  const title = values.title.trim()
  if (!title) errors.title = "Enter a title."
  else if (title.length > TITLE_MAX) {
    errors.title = `Keep the title to ${TITLE_MAX} characters.`
  }
  const description = descriptionError(values.description.trim())
  if (description) errors.description = description
  const start = fromLocalInput(values.start, tz)
  const end = fromLocalInput(values.end, tz)
  if (!start) errors.start = "Enter a start date and time."
  if (!end) errors.end = "Enter an end date and time."
  else if (start && end <= start) errors.end = "End must be after the start."
  return errors
}

/** What the form sends for a new event, and compares an edit against. */
type EventBody = {
  title: string
  description: string | null
  start_time: string
  end_time: string
  task_id: number | null
}

/**
 * The fields of an edit that differ from the event: PATCH sends only these.
 * A time counts as changed only if its field's text changed: parsing the
 * text back is ambiguous in a repeated DST hour (the second 03:30 reads as
 * the first), and would move an event whose time was never touched.
 */
function changes(
  event: CalendarEvent,
  next: EventBody,
  timeEdited: { start: boolean; end: boolean }
) {
  const body: EventUpdate = {}
  if (next.title !== event.title) body.title = next.title
  if (next.description !== event.description) {
    body.description = next.description
  }
  if (timeEdited.start) body.start_time = next.start_time
  if (timeEdited.end) body.end_time = next.end_time
  if (next.task_id !== event.task_id) body.task_id = next.task_id
  return body
}

/** The 409 of a user at their cap of events (#329): not an overlap. */
const EVENTS_LIMIT = "events_limit"

/** The events in the way, as the 409's details list them. */
function conflictsOf(error: unknown): CalendarEvent[] | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  if (error.code === EVENTS_LIMIT) return null
  if (!Array.isArray(error.details)) return []
  return (error.details as ScheduleEvent[]).map(toCalendarEvent)
}

function ConflictList({ events, tz }: { events: CalendarEvent[]; tz: string }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {events.map((event) => (
        <li key={event.id}>
          {eventLabel(event, tz)} (
          {dayLabel(toLocalInput(event.start, tz).slice(0, 10), "EEE d MMM")})
        </li>
      ))}
    </ul>
  )
}

type EventDialogProps = {
  mode: EventDialogMode
  tz: string
  onClose(): void
  /** The ids of events that overlap the time in the form, to mark in the grid. */
  onConflictsChange(ids: ReadonlySet<number>): void
}

/**
 * Create or edit an event; delete it after a confirmation. While the time
 * is edited the server is asked which events overlap it, and they are listed
 * here and marked in the grid; saving stays possible, the server has the last
 * word (a 409 lists what is in the way). Times are read and shown in tz.
 */
export function EventDialog({
  mode,
  tz,
  onClose,
  onConflictsChange,
}: EventDialogProps) {
  const editing = mode.kind === "edit" ? mode.event : null
  const [initial] = useState(() => initialValues(mode, tz))
  const [values, setValues] = useState(initial)
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [refused, setRefused] = useState<CalendarEvent[] | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const startRef = useRef<HTMLInputElement>(null)
  const endRef = useRef<HTMLInputElement>(null)
  const taskRef = useRef<HTMLSelectElement>(null)

  const tasks = useTaskOptions()
  const save = useSaveEvent()
  const remove = useDeleteEvent()

  const start = fromLocalInput(values.start, tz)
  const end = fromLocalInput(values.end, tz)
  const range: Interval | null =
    start && end && end > start ? { start, end } : null
  const live = useConflicts(range, editing?.id ?? null)
  const conflicts = refused ?? live
  const conflictIds = conflicts.map((e) => e.id).join(",")

  useEffect(() => {
    onConflictsChange(
      new Set(conflictIds ? conflictIds.split(",").map(Number) : [])
    )
  }, [conflictIds, onConflictsChange])

  function set<K extends keyof Values>(name: K, value: Values[K]) {
    setValues((current) => ({ ...current, [name]: value }))
    if (name === "start" || name === "end") setRefused(null)
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    const found = validate(values, tz)
    setErrors(found)
    const first = (["title", "start", "end", "description"] as const).find(
      (n) => found[n]
    )
    if (first) {
      const refs = {
        title: titleRef,
        description: descriptionRef,
        start: startRef,
        end: endRef,
      }
      refs[first].current?.focus()
      return
    }
    const body = {
      title: values.title.trim(),
      description: values.description.trim() || null,
      start_time: start!.toISOString(),
      end_time: end!.toISOString(),
      task_id: values.taskId ? Number(values.taskId) : null,
    }
    const request = editing
      ? {
          kind: "update" as const,
          id: editing.id,
          body: changes(editing, body, {
            start: values.start !== initial.start,
            end: values.end !== initial.end,
          }),
        }
      : { kind: "create" as const, body }
    if (request.kind === "update" && Object.keys(request.body).length === 0) {
      onClose()
      return
    }
    save.mutate(request, {
      onSuccess: onClose,
      onError(error) {
        const inTheWay = conflictsOf(error)
        if (inTheWay) {
          setRefused(inTheWay)
          return
        }
        if (
          error instanceof ApiError &&
          error.status === 404 &&
          error.message === "Task not found"
        ) {
          setErrors({ task: "This task no longer exists. Pick another." })
          taskRef.current?.focus()
          return
        }
        if (error instanceof ApiError && error.status === 404) {
          setFormError("This event no longer exists.")
          return
        }
        if (error instanceof ApiError && error.code === EVENTS_LIMIT) {
          // The server's message names the cap and what to do.
          setFormError(error.message)
          return
        }
        setFormError(formErrorFrom(error))
      },
    })
  }

  function onDelete() {
    if (!editing) return
    remove.mutate(editing.id, {
      onSuccess: onClose,
      onError(error) {
        setConfirmDelete(false)
        setFormError(
          error instanceof ApiError && error.status === 404
            ? "This event no longer exists."
            : formErrorFrom(error)
        )
      },
    })
  }

  const linked = tasks.data?.find((task) => String(task.id) === values.taskId)
  const unknownTask =
    values.taskId !== "" && tasks.data !== undefined && !linked

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent initialFocus={titleRef} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit event" : "New event"}</DialogTitle>
          <DialogDescription>Times in {tz}</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FieldGroup>
            {formError && (
              <Alert variant="destructive">
                <AlertTitle>{formError}</AlertTitle>
              </Alert>
            )}
            {conflicts.length > 0 && (
              <Alert variant={refused ? "destructive" : "default"}>
                <TriangleAlertIcon aria-hidden="true" />
                <AlertTitle>
                  {refused
                    ? "Could not save: this time overlaps with"
                    : "Overlaps with"}
                </AlertTitle>
                <AlertDescription>
                  <ConflictList events={conflicts} tz={tz} />
                </AlertDescription>
              </Alert>
            )}
            <Field data-invalid={!!errors.title || undefined}>
              <FieldLabel htmlFor="event-title">Title</FieldLabel>
              <Input
                id="event-title"
                ref={titleRef}
                value={values.title}
                aria-invalid={!!errors.title || undefined}
                aria-describedby={
                  errors.title ? "event-title-error" : undefined
                }
                onChange={(e) => set("title", e.target.value)}
              />
              <FieldError id="event-title-error">{errors.title}</FieldError>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.start || undefined}>
                <FieldLabel htmlFor="event-start">Start</FieldLabel>
                <Input
                  id="event-start"
                  type="datetime-local"
                  ref={startRef}
                  value={values.start}
                  aria-invalid={!!errors.start || undefined}
                  aria-describedby={
                    errors.start ? "event-start-error" : undefined
                  }
                  onChange={(e) => set("start", e.target.value)}
                />
                <FieldError id="event-start-error">{errors.start}</FieldError>
              </Field>
              <Field data-invalid={!!errors.end || undefined}>
                <FieldLabel htmlFor="event-end">End</FieldLabel>
                <Input
                  id="event-end"
                  type="datetime-local"
                  ref={endRef}
                  value={values.end}
                  aria-invalid={!!errors.end || undefined}
                  aria-describedby={errors.end ? "event-end-error" : undefined}
                  onChange={(e) => set("end", e.target.value)}
                />
                <FieldError id="event-end-error">{errors.end}</FieldError>
              </Field>
            </div>
            <Field data-invalid={!!errors.task || undefined}>
              <FieldLabel htmlFor="event-task">Task</FieldLabel>
              <NativeSelect
                id="event-task"
                ref={taskRef}
                value={values.taskId}
                disabled={tasks.isPending}
                aria-invalid={!!errors.task || undefined}
                aria-describedby={errors.task ? "event-task-error" : undefined}
                onChange={(e) => {
                  set("taskId", e.target.value)
                  setErrors((current) => ({ ...current, task: undefined }))
                }}
              >
                <NativeSelectOption value="">No task</NativeSelectOption>
                {tasks.data?.map((task) => (
                  <NativeSelectOption key={task.id} value={String(task.id)}>
                    {task.title}
                  </NativeSelectOption>
                ))}
                {unknownTask && (
                  <NativeSelectOption value={values.taskId}>
                    Task #{values.taskId}
                  </NativeSelectOption>
                )}
              </NativeSelect>
              {linked && (
                <FieldDescription>
                  Linked task:{" "}
                  <Link to={`/tasks/${linked.id}`}>{linked.title}</Link>
                </FieldDescription>
              )}
              {tasks.isError && (
                <FieldDescription>Could not load your tasks.</FieldDescription>
              )}
              <FieldError id="event-task-error">{errors.task}</FieldError>
            </Field>
            <Field data-invalid={!!errors.description || undefined}>
              <FieldLabel htmlFor="event-description">Description</FieldLabel>
              <Textarea
                id="event-description"
                // Grows with the text up to 16rem, then scrolls: a long description
                // would push the save button off the screen (#253).
                className="max-h-64"
                ref={descriptionRef}
                value={values.description}
                aria-invalid={!!errors.description || undefined}
                aria-describedby={
                  errors.description ? "event-description-error" : undefined
                }
                onChange={(e) => set("description", e.target.value)}
              />
              <FieldError id="event-description-error">
                {errors.description}
              </FieldError>
            </Field>
          </FieldGroup>
          <DialogFooter className="sm:justify-between">
            {editing ? (
              <Button
                type="button"
                variant="destructive"
                onClick={() => setConfirmDelete(true)}
              >
                Delete
              </Button>
            ) : (
              <span />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <DialogClose render={<Button type="button" variant="outline" />}>
                Cancel
              </DialogClose>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
      {editing && (
        <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete “{editing.title}”?</AlertDialogTitle>
              <AlertDialogDescription>
                The event is removed from your calendar. This cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={remove.isPending}
                onClick={onDelete}
              >
                {remove.isPending && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                Delete event
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Dialog>
  )
}
