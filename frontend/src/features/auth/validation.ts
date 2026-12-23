import { ApiError, NetworkError } from "@/lib/api/errors"

// Same limits as NewPassword in app/modules/auth/schemas.py.
export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128
// A shorter name before the "@" is in too many words to refuse, as on the
// server (EMAIL_NAME_MIN in app/modules/auth/passwords.py).
const EMAIL_NAME_MIN = 4
export const CONTAINS_EMAIL = "The password must not contain your email."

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

/**
 * The rules of a new password the browser can check (#207). Whether it is
 * common or has leaked is the server's call, with its own lists.
 */
export function validateNewPassword(value: string, email = ""): string | null {
  if (!value) return "Enter a password."
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters.`
  }
  if (value.length > PASSWORD_MAX_LENGTH) {
    return `Use at most ${PASSWORD_MAX_LENGTH} characters.`
  }
  if (holdsEmail(value, email)) return CONTAINS_EMAIL
  return null
}

/**
 * Whether the password holds the email, or the name before its "@" (the
 * part before a "+" tag, of 4 letters or more), in any case: the same rule
 * as the server's holds_email.
 */
export function holdsEmail(password: string, email: string): boolean {
  const address = email.trim().toLowerCase()
  if (!address) return false
  const lower = password.toLowerCase()
  if (lower.includes(address)) return true
  const name = address.split("@")[0]!.split("+")[0]!
  return name.length >= EMAIL_NAME_MIN && lower.includes(name)
}

/** A repeat of the field `of`, checked before the form is sent. */
export function validateRepeat(of: string, empty: string) {
  return (value: string, values: Record<string, string>): string | null => {
    if (!value) return empty
    return value === values[of] ? null : "The passwords differ."
  }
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

/** Under the field when a password the user confirms with is not theirs. */
export const WRONG_PASSWORD = "This is not your password."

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
