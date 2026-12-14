import type { TaskStatus, TaskUpdate } from "@/features/tasks/api"
import type { Task } from "@/features/tasks/board"
import { fromLocalInput, toLocalInput } from "@/features/calendar/dates"
import { descriptionError } from "@/lib/limits"

/*
 * The task details form without React: what the fields show for a task,
 * what is wrong with them, and what PATCH /tasks/{id} gets on save.
 */

export const TITLE_MAX = 200 // tasks.title is String(200)
/** estimated_duration is an int4 column. */
const MINUTES_MAX = 2_147_483_647

export const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  done: "Done",
  archived: "Archived",
}

/** 1 is the highest priority, as on the board's P1..P5 badges. */
export const PRIORITY_LABELS: Record<number, string> = {
  1: "Highest",
  2: "High",
  3: "Medium",
  4: "Low",
  5: "Lowest",
}

/** The fields as text, the way the inputs hold them; "" is empty. */
export type FormValues = {
  title: string
  description: string
  status: TaskStatus
  priority: string
  /** A datetime-local value in the user's timezone. */
  due: string
  projectId: string
  /** Minutes. */
  estimate: string
}

export type FormErrors = Partial<
  Record<"title" | "description" | "due" | "estimate" | "project", string>
>

export function formValues(task: Task, tz: string): FormValues {
  return {
    title: task.title,
    description: task.description ?? "",
    status: task.status,
    priority: String(task.priority),
    due: task.due_at ? toLocalInput(new Date(task.due_at), tz) : "",
    projectId: task.project_id != null ? String(task.project_id) : "",
    estimate:
      task.estimated_duration != null ? String(task.estimated_duration) : "",
  }
}

function minutes(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null
  const number = Number(value)
  return number > 0 && number <= MINUTES_MAX ? number : null
}

export function validate(values: FormValues, tz: string): FormErrors {
  const errors: FormErrors = {}
  const title = values.title.trim()
  if (!title) errors.title = "Enter a title."
  else if (title.length > TITLE_MAX) {
    errors.title = `Keep the title to ${TITLE_MAX} characters.`
  }
  const description = descriptionError(values.description.trim())
  if (description) errors.description = description
  if (values.due && !fromLocalInput(values.due, tz)) {
    errors.due = "Enter a valid date and time."
  }
  if (values.estimate.trim() && minutes(values.estimate) === null) {
    errors.estimate = "Enter a whole number of minutes, more than 0."
  }
  return errors
}

/**
 * The fields that differ from the task, as PATCH /tasks/{id} takes them;
 * call it on valid values. The deadline and the description count as
 * changed only if their text differs from initial, the task's fields as the
 * form shows them (formValues(task, tz), so as the server last sent them):
 * reading the deadline back is ambiguous in a repeated DST hour and would
 * move a deadline never touched, and a description is sent trimmed.
 */
export function changes(
  task: Task,
  values: FormValues,
  initial: FormValues,
  tz: string
): TaskUpdate {
  const body: TaskUpdate = {}
  const title = values.title.trim()
  if (title !== task.title) body.title = title
  // Only an edited description is sent: a saved one with spaces around it
  // would be trimmed by a save of any other field.
  if (values.description !== initial.description) {
    body.description = values.description.trim() || null
  }
  if (values.status !== task.status) body.status = values.status
  const priority = Number(values.priority)
  if (priority !== task.priority) body.priority = priority
  if (values.due !== initial.due) {
    body.due_at = values.due
      ? fromLocalInput(values.due, tz)!.toISOString()
      : null
  }
  const projectId = values.projectId ? Number(values.projectId) : null
  if (projectId !== (task.project_id ?? null)) body.project_id = projectId
  const estimate = values.estimate.trim() ? minutes(values.estimate) : null
  if (estimate !== task.estimated_duration) {
    body.estimated_duration = estimate
  }
  return body
}

/** 90 → "1 h 30 min". */
export function formatDuration(total: number): string {
  const hours = Math.floor(total / 60)
  const rest = total % 60
  if (!hours) return `${rest} min`
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}
