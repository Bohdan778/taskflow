/** The largest id the API takes in a path (ID_MAX in app/core: 2**31 - 1). */
export const ID_MAX = 2_147_483_647

/**
 * An id from the URL (/tasks/:taskId, /projects/:projectId) as a number, or
 * null when it cannot be one: not a positive whole number, or past the
 * largest id. The server answers 422 to those, not 404, so they are told
 * apart here and shown as not found without asking it.
 */
export function parseRouteId(value: string | undefined): number | null {
  if (!value || !/^[1-9]\d{0,9}$/.test(value)) return null
  const id = Number(value)
  return id <= ID_MAX ? id : null
}
