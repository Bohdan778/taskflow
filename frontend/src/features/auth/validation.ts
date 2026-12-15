import { ApiError, NetworkError } from "@/lib/api/errors"

// Same limits as UserCreate in app/schemas/user.py.
export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128

/**
 * A quick shape check (something@domain.tld) so typos are caught before a
 * round trip; the backend's EmailStr has the final say.
 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function validateEmail(value: string): string | null {
  const email = value.trim()
  if (!email) return "Enter your email."
  if (!EMAIL_SHAPE.test(email)) return "Enter a valid email address."
  return null
}

export function validateLoginPassword(value: string): string | null {
  return value ? null : "Enter your password."
}

export function validateNewPassword(value: string): string | null {
  if (!value) return "Enter a password."
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters.`
  }
  if (value.length > PASSWORD_MAX_LENGTH) {
    return `Use at most ${PASSWORD_MAX_LENGTH} characters.`
  }
  return null
}

export type AuthField = "email" | "password"

const AUTH_FIELDS: readonly string[] = ["email", "password"]

/**
 * Field messages from a 422: the backend lists each failed field as
 * {loc: ["body", field], msg} (app/core/errors.py).
 */
export function fieldErrorsFrom(
  error: unknown
): Partial<Record<AuthField, string>> {
  const errors: Partial<Record<AuthField, string>> = {}
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) {
    return errors
  }
  for (const detail of error.details as unknown[]) {
    if (typeof detail !== "object" || detail === null) continue
    const { loc, msg } = detail as { loc?: unknown; msg?: unknown }
    if (!Array.isArray(loc) || loc.length !== 2 || loc[0] !== "body") continue
    const field = loc[1]
    if (typeof field !== "string" || !AUTH_FIELDS.includes(field)) continue
    if (typeof msg !== "string") continue
    errors[field as AuthField] ??= msg
  }
  return errors
}

/** A message for the whole form, for failures that are not about one field. */
export function formErrorFrom(error: unknown): string {
  if (error instanceof NetworkError) return error.message
  if (error instanceof ApiError && error.status === 429) {
    const minutes = retryMinutes(error.details)
    return minutes === null
      ? "Too many attempts. Wait a minute and try again."
      : `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`
  }
  return "Something went wrong. Try again."
}

/** Whole minutes, rounded up, from a 429's details.retry_after (#236). */
function retryMinutes(details: unknown): number | null {
  if (typeof details !== "object" || details === null) return null
  const seconds = (details as { retry_after?: unknown }).retry_after
  if (typeof seconds !== "number" || !(seconds > 0)) return null
  return Math.ceil(seconds / 60)
}
