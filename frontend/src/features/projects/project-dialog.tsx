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
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { formErrorFrom } from "@/features/auth/validation"
import {
  useCreateProject,
  useUpdateProject,
  type ProjectCreate,
  type ProjectUpdate,
} from "@/features/projects/api"
import { ColorPicker } from "@/features/projects/color-picker"
import type { Project } from "@/features/tasks/api"
import { ApiError } from "@/lib/api"
import { descriptionError } from "@/lib/limits"

// The same limits as ProjectCreate in app/modules/projects/schemas.py.
const NAME_MAX = 100

type Values = { name: string; description: string; color: string | null }
type Errors = Partial<Record<"name" | "description", string>>

function validate(values: Values): Errors {
  const errors: Errors = {}
  const name = values.name.trim()
  if (!name) errors.name = "Enter a name."
  else if (name.length > NAME_MAX) {
    errors.name = `Keep the name to ${NAME_MAX} characters.`
  }
  const description = descriptionError(values.description.trim())
  if (description) errors.description = description
  return errors
}

/** A new project: the name, and the other fields only if filled in. */
function createBody(values: Values): ProjectCreate {
  const body: ProjectCreate = { name: values.name.trim() }
  const description = values.description.trim()
  if (description) body.description = description
  if (values.color !== null) body.color = values.color
  return body
}

/** The fields of an edit that differ from the project: PATCH sends only these. */
function changes(project: Project, values: Values): ProjectUpdate {
  const body: ProjectUpdate = {}
  const name = values.name.trim()
  const description = values.description.trim() || null
  if (name !== project.name) body.name = name
  if (description !== project.description) body.description = description
  if (values.color !== project.color) body.color = values.color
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

export type SavedKind = "created" | "saved"

type ProjectDialogProps = {
  /** The project to edit; without one, the dialog creates a project. */
  project?: Project
  onClose(): void
  onSaved(project: Project, kind: SavedKind): void
}

/**
 * Create a project or edit one: its name, description and color. Mounted
 * while open, so every opening starts from the project as it is.
 */
export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: ProjectDialogProps) {
  const [values, setValues] = useState<Values>(() => ({
    name: project?.name ?? "",
    description: project?.description ?? "",
    color: project?.color ?? null,
  }))
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const create = useCreateProject()
  const update = useUpdateProject(project?.id ?? 0)
  const pending = create.isPending || update.isPending

  function set<K extends keyof Values>(name: K, value: Values[K]) {
    setValues((current) => ({ ...current, [name]: value }))
  }

  function showErrors(found: Errors) {
    setErrors(found)
    if (found.name) nameRef.current?.focus()
    else if (found.description) descriptionRef.current?.focus()
  }

  function onError(error: unknown) {
    const fields = fieldErrorsFrom(error)
    if (fields.name || fields.description) {
      showErrors(fields)
    } else if (error instanceof ApiError && error.status === 404) {
      setFormError("This project no longer exists.")
    } else {
      setFormError(formErrorFrom(error))
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    const found = validate(values)
    showErrors(found)
    if (found.name || found.description) return
    if (!project) {
      create.mutate(createBody(values), {
        onSuccess: (created) => onSaved(created, "created"),
        onError,
      })
      return
    }
    const body = changes(project, values)
    if (Object.keys(body).length === 0) {
      onClose()
      return
    }
    update.mutate(body, {
      onSuccess: (saved) => onSaved(saved, "saved"),
      onError,
    })
  }

  const title = project ? "Edit project" : "New project"
  return (
    <Dialog
      open
      // Not while saving: the outcome would be lost with the dialog, and a
      // create could be sent again.
      onOpenChange={(open) => !open && !pending && onClose()}
    >
      <DialogContent initialFocus={nameRef} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FieldGroup>
            {formError && (
              <Alert variant="destructive">
                <AlertTitle>{formError}</AlertTitle>
              </Alert>
            )}
            <Field data-invalid={!!errors.name || undefined}>
              <FieldLabel htmlFor="project-name">Name</FieldLabel>
              <Input
                id="project-name"
                ref={nameRef}
                value={values.name}
                autoComplete="off"
                aria-invalid={!!errors.name || undefined}
                aria-describedby={
                  errors.name ? "project-name-error" : undefined
                }
                onChange={(e) => set("name", e.target.value)}
              />
              <FieldError id="project-name-error">{errors.name}</FieldError>
            </Field>
            <Field data-invalid={!!errors.description || undefined}>
              <FieldLabel htmlFor="project-description">Description</FieldLabel>
              <Textarea
                id="project-description"
                // Grows with the text up to 16rem, then scrolls: a long description
                // would push the save button off the screen (#253).
                className="max-h-64"
                ref={descriptionRef}
                value={values.description}
                aria-invalid={!!errors.description || undefined}
                aria-describedby={
                  errors.description ? "project-description-error" : undefined
                }
                onChange={(e) => set("description", e.target.value)}
              />
              <FieldError id="project-description-error">
                {errors.description}
              </FieldError>
            </Field>
            <Field>
              <FieldTitle id="project-color-label">Color</FieldTitle>
              <ColorPicker
                name="project-color"
                labelledBy="project-color-label"
                original={project?.color ?? null}
                value={values.color}
                onChange={(color) => set("color", color)}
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
              {project ? "Save changes" : "Create project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
