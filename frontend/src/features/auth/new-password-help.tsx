import { CheckIcon, CircleIcon } from "lucide-react"
import { useDeferredValue, useEffect, useMemo, useState } from "react"

import {
  loadStrength,
  STRENGTH_LABELS,
  type Estimate,
  type Strength,
} from "@/features/auth/password-strength"
import {
  holdsEmail,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "@/features/auth/validation"
import { cn } from "@/lib/utils"

type Props = {
  /** The new password as typed. */
  password: string
  /** The user's email, when known: a password must not hold it. */
  email?: string
  /** The id of the rules, for the field's aria-describedby. */
  rulesId: string
}

/**
 * Under a new password field (#207): a strength meter and the rules, each
 * marked once it is met. Nothing here depends on colour alone: the meter
 * says its level in words, and each rule says whether it is met. The level
 * is announced as it changes, politely.
 */
export function NewPasswordHelp({ password, email = "", rulesId }: Props) {
  const typed = useDeferredValue(password)
  const { strength, failed } = useStrength(typed, email)

  const lengthOk =
    typed.length >= PASSWORD_MIN_LENGTH && typed.length <= PASSWORD_MAX_LENGTH
  const rules: { label: string; met: boolean | null }[] = [
    {
      label: `${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`,
      met: lengthOk,
    },
  ]
  // Without the estimator the browser cannot tell: the server still checks.
  if (!failed) {
    rules.push({
      label: "Not a common password",
      // Unknown until the estimator has loaded and something is typed.
      met: typed && strength ? !strength.common : null,
    })
  }
  if (email.trim()) {
    rules.push({
      label: "Does not contain your email",
      met: typed ? !holdsEmail(typed, email) : null,
    })
  }

  return (
    <div className="flex flex-col gap-2">
      <StrengthMeter strength={typed ? strength : null} />
      <ul id={rulesId} className="flex flex-col gap-1 text-sm">
        {rules.map(({ label, met }) => (
          <li
            key={label}
            className={cn(
              "flex items-center gap-2",
              met ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {met ? (
              <CheckIcon
                aria-hidden="true"
                className="size-3.5 text-chart-3"
                data-testid="rule-met"
              />
            ) : (
              <CircleIcon aria-hidden="true" className="size-3.5" />
            )}
            <span>
              {label}
              <span className="sr-only">{met ? ", done" : ", not yet"}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Long phrases of a few words work well. We also check that the password
        has not appeared in a known data breach.
      </p>
    </div>
  )
}

/** The estimate of `password`, once the estimator has loaded (the first
 * time something is typed); null before. `failed`: it could not load. */
function useStrength(
  password: string,
  email: string
): { strength: Strength | null; failed: boolean } {
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!password || estimate || failed) return
    let live = true
    loadStrength().then(
      (loaded) => live && setEstimate(() => loaded),
      // The meter is a guide: without it the rules and the server still hold.
      () => live && setFailed(true)
    )
    return () => {
      live = false
    }
  }, [password, estimate, failed])

  const strength = useMemo(() => {
    if (!estimate || !password) return null
    const address = email.trim().toLowerCase()
    const inputs = address ? [address, address.split("@")[0]!] : []
    return estimate(password, inputs)
  }, [estimate, password, email])
  return { strength, failed }
}

const SEGMENTS = 4

function StrengthMeter({ strength }: { strength: Strength | null }) {
  const filled = strength ? Math.max(1, strength.score) : 0
  const tone =
    !strength || strength.score <= 1
      ? "bg-destructive"
      : strength.score === 2
        ? "bg-chart-4"
        : "bg-chart-3"

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-1" aria-hidden="true" data-testid="strength-bar">
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <span
            key={i}
            data-filled={i < filled || undefined}
            className={cn(
              "h-1.5 flex-1 rounded-full",
              i < filled ? tone : "bg-muted"
            )}
          />
        ))}
      </div>
      <p className="min-h-5 text-sm text-muted-foreground">
        {/* Always there, so a screen reader hears what appears in it. Only
            the level, which changes now and then: the tip may change on
            nearly every key and would keep cutting in while one types. */}
        <span aria-live="polite" className="font-medium text-foreground">
          {strength && `Strength: ${STRENGTH_LABELS[strength.score]}.`}
        </span>
        {strength?.hint && ` ${strength.hint}`}
      </p>
    </div>
  )
}
