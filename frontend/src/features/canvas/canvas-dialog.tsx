import { useRef, useState, type FormEvent } from "react"

import { Alert, AlertTitle } from "@/components/ui/alert"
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
  useCreateCanvas,
  useUpdateCanvas,
  type Canvas,
  type CanvasCreate,
  type CanvasUpdate,
} from "@/features/canvas/api"
import { ApiError } from "@/lib/api"
import { descriptionError } from "@/lib/limits"

// NAME_MAX in app/modules/canvases/models.py.
export const NAME_MAX = 100

type Values = { name: string; description: string }
type Errors = Partial<Record<keyof Values, string>>

function validate(values: Values): Errors {
  const errors: Errors = {}
  const name = values.name.trim()
  // In characters, as the server counts them: an emoji is one.
  if (!name) errors.name = "Enter a name."
  else if ([...name].length > NAME_MAX) {
    errors.name = `Keep the name to ${NAME_MAX} characters.`
  }
  const description = descriptionError(values.description.trim())
  if (description) errors.description = description
  return errors
}

function createBody(values: Values): CanvasCreate {
  const body: CanvasCreate = { name: values.name.trim() }
  const description = values.description.trim()
  if (description) body.description = description
  return body
}

/** The fields that differ from the canvas: PATCH sends only these. */
function changes(canvas: Canvas, values: Values): CanvasUpdate {
  const body: CanvasUpdate = {}
  const name = values.name.trim()
  const description = values.description.trim() || null
  if (name !== canvas.name) body.name = name
  if (description !== canvas.description) body.description = description
  return body
}

/** Field messages from a 422: {loc: ["body", field], msg} per failed field. */
function fieldErrorsFrom(error: unknown): Errors {
  const errors: Errors = {}
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) {
    return errors
  }
  for (const detail of error.details as unknown[]) {
    if (typeof detail !== "object" || detail === null) continue
    const { loc, msg } = detail as { loc?: unknown; msg?: unknown }
    if (!Array.isArray(loc) || loc[0] !== "body" || typeof msg !== "string") {
      continue
    }
    const field: unknown = loc[1]
    if (field === "name" || field === "description") errors[field] ??= msg
  }
  return errors
}

/**
 * The message for a write on a canvas that failed: the server's own for the
 * limit of 100 canvases (409 canvas_limit), which says what to do.
 */
export function canvasErrorFrom(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return "This canvas no longer exists."
    if (error.code === "canvas_limit") return error.message
  }
  return formErrorFrom(error)
}

export type SavedKind = "created" | "saved"

type CanvasDialogProps = {
  /** The canvas to rename; without one, the dialog creates a canvas. */
  canvas?: Canvas
  onClose(): void
  onSaved(canvas: Canvas, kind: SavedKind): void
}

/**
 * New canvas, or Rename: its name and description. Mounted while open, so
 * every opening starts from the canvas as it is.
 */
export function CanvasDialog({ canvas, onClose, onSaved }: CanvasDialogProps) {
  const [values, setValues] = useState<Values>(() => ({
    name: canvas?.name ?? "",
    description: canvas?.description ?? "",
  }))
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const create = useCreateCanvas()
  const update = useUpdateCanvas(canvas?.id ?? 0)
  const pending = create.isPending || update.isPending

  function set(name: keyof Values, value: string) {
    setValues((current) => ({ ...current, [name]: value }))
  }

  function showErrors(found: Errors) {
    setErrors(found)
    if (found.name) nameRef.current?.focus()
    else if (found.description) descriptionRef.current?.focus()
  }

  function onError(error: unknown) {
    const fields = fieldErrorsFrom(error)
    if (fields.name || fields.description) showErrors(fields)
    else setFormError(canvasErrorFrom(error))
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    const found = validate(values)
    showErrors(found)
    if (found.name || found.description) return
    if (!canvas) {
      create.mutate(createBody(values), {
        onSuccess: (created) => onSaved(created, "created"),
        onError,
      })
      return
    }
    const body = changes(canvas, values)
    if (Object.keys(body).length === 0) {
      onClose()
      return
    }
    update.mutate(body, {
      onSuccess: (saved) => onSaved(saved, "saved"),
      onError,
    })
  }

  return (
    <Dialog
      open
      // Not while saving: the outcome would be lost with the dialog, and a
      // create could be sent again.
      onOpenChange={(open) => !open && !pending && onClose()}
    >
      <DialogContent initialFocus={nameRef} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{canvas ? "Rename canvas" : "New canvas"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FieldGroup>
            {formError && (
              <Alert variant="destructive">
                <AlertTitle>{formError}</AlertTitle>
              </Alert>
            )}
            <Field data-invalid={!!errors.name || undefined}>
              <FieldLabel htmlFor="canvas-name">Name</FieldLabel>
              <Input
                id="canvas-name"
                ref={nameRef}
                value={values.name}
                autoComplete="off"
                aria-invalid={!!errors.name || undefined}
                aria-describedby={errors.name ? "canvas-name-error" : undefined}
                onChange={(e) => set("name", e.target.value)}
              />
              <FieldError id="canvas-name-error">{errors.name}</FieldError>
            </Field>
            <Field data-invalid={!!errors.description || undefined}>
              <FieldLabel htmlFor="canvas-description">Description</FieldLabel>
              <Textarea
                id="canvas-description"
                // Grows with the text up to 16rem, then scrolls (#253).
                className="max-h-64"
                ref={descriptionRef}
                value={values.description}
                aria-invalid={!!errors.description || undefined}
                aria-describedby={
                  errors.description ? "canvas-description-error" : undefined
                }
                onChange={(e) => set("description", e.target.value)}
              />
              <FieldError id="canvas-description-error">
                {errors.description}
              </FieldError>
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
              {canvas ? "Save changes" : "Create canvas"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
