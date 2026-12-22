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
  /** The whole password is one of zxcvbn's common passwords. */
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
          match.pattern === "dictionary" &&
          match.dictionaryName === "passwords-common" &&
          match.i === 0 &&
          match.j === password.length - 1
      ),
    }
  }
}

/** Words for each score: the meter is read as text, not only by its colour. */
export const STRENGTH_LABELS: Record<Score, string> = {
  0: "Very weak",
  1: "Weak",
  2: "Fair",
  3: "Good",
  4: "Strong",
}
