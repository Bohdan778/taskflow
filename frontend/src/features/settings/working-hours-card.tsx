import { CheckIcon } from "lucide-react"
import { useId, useRef, useState } from "react"

import { QueryState } from "@/components/query-state"
import { Alert, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { type UserSettings, useSettings } from "@/features/calendar/api"
import {
  DEFAULT_WORK_DAYS_TEXT,
  SETTINGS_DEFAULTS,
  WEEKDAYS,
} from "@/features/settings/defaults"
import { useUpdateSettings } from "@/features/settings/settings-api"
import { ApiError, bodyFieldError, describeError } from "@/lib/api/errors"
import { cn } from "@/lib/utils"

type Hours = Pick<UserSettings, "work_day_start" | "work_day_end" | "work_days">
type Time = "work_day_start" | "work_day_end"
type Key = keyof Hours
/** What the form holds: times as typed, days as pressed. */
type Draft = Partial<Record<Time, string> & { work_days: number[] }>

const TIMES: Time[] = ["work_day_start", "work_day_end"]
const KEYS: Key[] = [...TIMES, "work_days"]
const TIME_ERROR = "Enter a time, such as 09:00."
const ORDER_ERROR =
  "The working day must end after it starts, or at 00:00 (midnight)."
const DAYS_ERROR = "Choose at least one working day."

/** "09:00:00" from the server, as the time field shows it. */
function shownTime(saved: string): string {
  return saved.slice(0, 5)
}

/** The time typed as HH:MM, or null when it is not one. */
function parseTime(text: string): string | null {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : null
}

/**
 * Whether start..end is a working day, by the server's rule
 * (ends_after_start in app/modules/users/service.py): the end is later, or
 * 00:00, the end of the day. Hours over midnight (22:00-06:00) are not.
 */
function endsAfterStart(start: string, end: string): boolean {
  return end === "00:00" || end > start
}

function sameDays(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

/**
 * The working day (#367): when it starts and ends, and on which days. The
 * morning plan and the evening summary come at its start and end (#169),
 * and the calendar's free slots are looked for within it, so it is open
 * whether or not Telegram is linked.
 */
export function WorkingHoursCard() {
  const titleId = useId()
  const settings = useSettings()

  return (
    <Card
      id="working-hours"
      role="region"
      aria-labelledby={titleId}
      className="max-w-2xl scroll-mt-4"
    >
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          Working hours
        </CardTitle>
        <CardDescription>
          The morning plan comes when your working day starts and the evening
          summary when it ends, on working days. Free time in the calendar is
          looked for within these hours.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState
          query={settings}
          errorTitle="Could not load the working hours"
        >
          {(data) => <WorkingHoursForm saved={data} />}
        </QueryState>
      </CardContent>
    </Card>
  )
}

function WorkingHoursForm({ saved }: { saved: Hours }) {
  const [draft, setDraft] = useState<Draft>({})
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({})
  const [justSaved, setJustSaved] = useState(false)
  const update = useUpdateSettings()
  const inputs = useRef<Partial<Record<Key, HTMLElement | null>>>({})
  /** Fields edited since the last Save: the answer to it is not about them. */
  const editedSinceSave = useRef(new Set<Key>())

  const typed = (key: Time) => draft[key] ?? shownTime(saved[key])
  const days = draft.work_days ?? saved.work_days

  /** The client-side errors of the form as it is, by field. */
  const check = (): Partial<Record<Key, string>> => {
    const out: Partial<Record<Key, string>> = {}
    for (const key of TIMES) {
      if (parseTime(typed(key)) === null) out[key] = TIME_ERROR
    }
    const start = parseTime(typed("work_day_start"))
    const end = parseTime(typed("work_day_end"))
    if (start && end && !endsAfterStart(start, end)) {
      out.work_day_end = ORDER_ERROR
    }
    if (days.length === 0) out.work_days = DAYS_ERROR
    return out
  }

  /** The fields that differ from the saved ones, as the server takes them. */
  const changes = (): Partial<Hours> => {
    const out: Partial<Hours> = {}
    for (const key of TIMES) {
      const at = parseTime(typed(key))
      if (at !== null && at !== shownTime(saved[key])) out[key] = at
    }
    if (!sameDays(days, saved.work_days)) out.work_days = days
    return out
  }

  const edit = (patch: Draft) => {
    for (const key of Object.keys(patch) as Key[]) {
      editedSinceSave.current.add(key)
    }
    setDraft((current) => ({ ...current, ...patch }))
    setJustSaved(false)
    setErrors((current) => {
      const next = { ...current }
      for (const key of Object.keys(patch) as Key[]) delete next[key]
      // Either time may be what made the order wrong.
      if (TIMES.some((key) => key in patch)) delete next.work_day_end
      return next
    })
    if (update.isError) update.reset()
  }

  const dirty =
    Object.keys(changes()).length > 0 || Object.keys(check()).length > 0

  const focusFirst = (found: Partial<Record<Key, string>>) => {
    const first = KEYS.find((key) => found[key])
    if (first) inputs.current[first]?.focus()
  }

  const save = (event: React.FormEvent) => {
    event.preventDefault()
    const invalid = check()
    if (Object.keys(invalid).length > 0) {
      setErrors(invalid)
      focusFirst(invalid)
      return
    }
    const sent = changes()
    const edited = new Set<Key>()
    editedSinceSave.current = edited
    update.mutate(sent, {
      onSuccess: () => {
        // Edits made while this was saving stay, to be saved next.
        setDraft((current) => {
          const next = { ...current }
          for (const key of Object.keys(next) as Key[]) {
            if (!edited.has(key)) delete next[key]
          }
          return next
        })
        setErrors({})
        setJustSaved(true)
      },
      onError: (error) => {
        // A refusal of a value the form no longer has is not shown (#379).
        // Either time may be what the order refusal was about.
        const found = serverErrors(error, sent)
        for (const key of KEYS) if (edited.has(key)) delete found[key]
        if (TIMES.some((key) => edited.has(key))) delete found.work_day_end
        setErrors(found)
        // Not from a field the user is in the middle of (#381 review).
        if (edited.size === 0) focusFirst(found)
      },
    })
  }

  // A failed save no field says: not a refusal, or one of fields edited
  // since (#381 review), so the form says it was not saved. An edit resets
  // the failure, so this goes as soon as the form is changed.
  const formError =
    update.isError && Object.keys(errors).length === 0
      ? describeError(update.error)
      : null

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <FieldGroup className="gap-4">
        <div className="flex flex-wrap gap-4">
          <TimeField
            label="Start of the working day"
            value={typed("work_day_start")}
            defaultTime={SETTINGS_DEFAULTS.work_day_start}
            error={errors.work_day_start}
            inputRef={(el) => (inputs.current.work_day_start = el)}
            onChange={(text) => edit({ work_day_start: text })}
          />
          <TimeField
            label="End of the working day"
            value={typed("work_day_end")}
            defaultTime={SETTINGS_DEFAULTS.work_day_end}
            error={errors.work_day_end}
            inputRef={(el) => (inputs.current.work_day_end = el)}
            onChange={(text) => edit({ work_day_end: text })}
          />
        </div>
        <DaysField
          days={days}
          error={errors.work_days}
          firstRef={(el) => (inputs.current.work_days = el)}
          onChange={(next) => edit({ work_days: next })}
        />
      </FieldGroup>
      {formError && (
        <Alert variant="destructive">
          <AlertTitle>{formError}</AlertTitle>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          disabled={!dirty || update.isPending}
          focusableWhenDisabled
        >
          {update.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          Save
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {/* Not while the form holds an edit made during the save (#379). */}
          {justSaved && !dirty && "Working hours saved"}
        </p>
      </div>
    </form>
  )
}

/**
 * The server's message for each field it refused (422). The order refusal
 * names no field (InvalidWorkHours): it goes by End when times were sent.
 */
function serverErrors(
  error: unknown,
  sent: Partial<Hours>
): Partial<Record<Key, string>> {
  const out: Partial<Record<Key, string>> = {}
  if (!(error instanceof ApiError) || error.status !== 422) return out
  for (const key of KEYS) {
    const message = bodyFieldError(error, key)
    if (message) out[key] = message
  }
  if (error.details === null && TIMES.some((key) => key in sent)) {
    out.work_day_end = describeError(error)
  }
  return out
}

function TimeField({
  label,
  value,
  defaultTime,
  error,
  inputRef,
  onChange,
}: {
  label: string
  value: string
  /** What a new account has, said beside the field (#360). */
  defaultTime: string
  error: string | undefined
  inputRef(el: HTMLInputElement | null): void
  onChange(text: string): void
}) {
  const id = useId()
  const errorId = useId()
  const hintId = useId()
  const defaultId = useId()
  // The error takes the hint's place; the default stays, as what to put back.
  const describedBy = [error ? errorId : hintId, defaultId].join(" ")
  return (
    <Field className="w-auto" data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        ref={inputRef}
        id={id}
        type="time"
        step={60}
        className="max-w-32"
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <FieldError id={errorId}>{error}</FieldError>
      ) : (
        <FieldDescription id={hintId}>In your time zone.</FieldDescription>
      )}
      <FieldDescription id={defaultId}>
        Default: {defaultTime}.
      </FieldDescription>
    </Field>
  )
}

function DaysField({
  days,
  error,
  firstRef,
  onChange,
}: {
  days: number[]
  error: string | undefined
  firstRef(el: HTMLButtonElement | null): void
  onChange(days: number[]): void
}) {
  const labelId = useId()
  const errorId = useId()
  const defaultId = useId()
  const describedBy = [error ? errorId : null, defaultId]
    .filter(Boolean)
    .join(" ")
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldTitle id={labelId}>Working days</FieldTitle>
      <ToggleGroup
        multiple
        variant="outline"
        spacing={1}
        className="flex-wrap"
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        value={days.map(String)}
        onValueChange={(value: string[]) =>
          onChange(value.map(Number).sort((a, b) => a - b))
        }
      >
        {WEEKDAYS.map((name, i) => (
          <ToggleGroupItem
            key={name}
            ref={i === 0 ? firstRef : undefined}
            value={String(i + 1)}
            aria-label={name}
            // Each day says the error too: focus lands on a day, and a
            // group's description is not always read when entering it.
            aria-describedby={error ? errorId : undefined}
          >
            {/* A second cue besides the shade, which is faint in the dark
                theme. Always there and only hidden when off: pressing a day
                must not change its width and move the days after it. */}
            <CheckIcon
              data-icon="inline-start"
              aria-hidden="true"
              className={cn(!days.includes(i + 1) && "invisible")}
            />
            {name.slice(0, 3)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {error && <FieldError id={errorId}>{error}</FieldError>}
      <FieldDescription id={defaultId}>
        Default: {DEFAULT_WORK_DAYS_TEXT}.
      </FieldDescription>
    </Field>
  )
}
