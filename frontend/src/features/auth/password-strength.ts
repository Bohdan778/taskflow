/**
 * How hard a new password is to guess (#207), by zxcvbn-ts: it estimates
 * the guesses an attacker needs from dictionaries of common passwords,
 * words and names and from patterns (dates, repeats, keyboard rows), not
 * from "a capital, a digit and a symbol". Its dictionaries weigh about 2 MB,
 * so they load only where a new password is typed, the first time one is.
 *
 * Only a guide: the server has the final say (app/modules/auth/passwords.py),
 * with its own list of common passwords and a check against data breaches.
 */

export type Score = 0 | 1 | 2 | 3 | 4

export type Strength = {
  score: Score
  /** A short tip to make it stronger, or null when there is none. */
  hint: string | null
  /** The whole password is one easy pattern (COMMON_PATTERNS): a common
   * password, a word, "aaaaaaaa", "abcdefgh", a date. Of the passwords on
   * the server's lists with 8 characters or more, 19 of 3,848 are not
   * caught here, and most of those still rate weak. */
  common: boolean
}

export type Estimate = (password: string, userInputs: string[]) => Strength

let loading: Promise<Estimate> | null = null

/** The estimator, loaded once. A failed load can be tried again. */
export function loadStrength(): Promise<Estimate> {
  loading ??= load().catch((error: unknown) => {
    loading = null
    throw error
  })
  return loading
}

async function load(): Promise<Estimate> {
  const [{ ZxcvbnFactory }, common, en] = await Promise.all([
    import("@zxcvbn-ts/core"),
    import("@zxcvbn-ts/language-common"),
    import("@zxcvbn-ts/language-en"),
  ])
  const zxcvbn = new ZxcvbnFactory({
    translations: en.translations,
    graphs: common.adjacencyGraphs,
    dictionary: { ...common.dictionary, ...en.dictionary },
  })
  return (password, userInputs) => {
    const result = zxcvbn.check(password, userInputs)
    const { warning, suggestions } = result.feedback
    return {
      score: result.score,
      hint: warning ?? suggestions[0] ?? null,
      common: result.sequence.some(
        (match) =>
          match.i === 0 &&
          match.j === password.length - 1 &&
          COMMON_PATTERNS.includes(match.pattern)
      ),
    }
  }
}

/**
 * Patterns that, matching the whole password, make it easy to guess: one
 * word or common password of any dictionary, also spelled l33t or
 * backwards, a repeat, a sequence, a keyboard row or a date.
 */
const COMMON_PATTERNS = ["dictionary", "repeat", "sequence", "spatial", "date"]

/** Words for each score: the meter is read as text, not only by its colour. */
export const STRENGTH_LABELS: Record<Score, string> = {
  0: "Very weak",
  1: "Weak",
  2: "Fair",
  3: "Good",
  4: "Strong",
}
