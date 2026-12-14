/**
 * An error response from the backend. The API sends
 * `{"error": {"code", "message", "details"}}` for every error (app/core/errors.py).
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: unknown

  constructor(status: number, code: string, message: string, details: unknown) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.details = details
  }
}

/**
 * The request never got a response: fetch itself rejected (offline, DNS,
 * CORS, connection reset). The original error is kept as `cause`.
 */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super("Could not reach the server. Check your connection.", { cause })
    this.name = "NetworkError"
  }
}

type ErrorBody = {
  error: { code: string; message: string; details?: unknown }
}

function isErrorBody(body: unknown): body is ErrorBody {
  if (typeof body !== "object" || body === null || !("error" in body)) {
    return false
  }
  const { error } = body as { error: unknown }
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  )
}

/** Builds an ApiError from a response status and its parsed body (any shape). */
export function toApiError(status: number, body: unknown): ApiError {
  if (isErrorBody(body)) {
    const { code, message, details = null } = body.error
    return new ApiError(status, code, message, details)
  }
  return new ApiError(
    status,
    `http_${status}`,
    `Request failed with status ${status}`,
    null
  )
}

/**
 * A message to show the user for a failed request. The backend's and the
 * network error's messages are written for people; any other error is a bug
 * in the page, and its message (e.g. "x is undefined") means nothing to them.
 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError || error instanceof NetworkError) {
    return error.message
  }
  return "Something went wrong. Try again."
}

/**
 * The server's message for one field of the request body, from a 422's
 * details (`[{"loc": ["body", field], "msg"}]`), or undefined.
 */
export function bodyFieldError(
  error: unknown,
  field: string
): string | undefined {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) {
    return undefined
  }
  for (const detail of error.details as unknown[]) {
    if (typeof detail !== "object" || detail === null) continue
    const { loc, msg } = detail as { loc?: unknown; msg?: unknown }
    if (
      Array.isArray(loc) &&
      loc[0] === "body" &&
      loc[1] === field &&
      typeof msg === "string"
    ) {
      return msg
    }
  }
  return undefined
}
