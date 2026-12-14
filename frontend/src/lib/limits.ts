/** Limits on user text the server holds too (app/core/limits.py, #253). */

export const DESCRIPTION_MAX = 5000

/**
 * The description's error, or undefined: counted in characters, as the
 * server does, so an emoji is one character, not two UTF-16 units.
 */
export function descriptionError(text: string): string | undefined {
  return [...text].length > DESCRIPTION_MAX
    ? `Keep the description to ${DESCRIPTION_MAX} characters.`
    : undefined
}
