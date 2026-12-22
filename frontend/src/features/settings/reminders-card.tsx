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
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { type UserSettings, useSettings } from "@/features/calendar/api"
import { SETTINGS_DEFAULTS } from "@/features/settings/defaults"
import { useUpdateSettings } from "@/features/settings/settings-api"
import { useTelegramStatus } from "@/features/settings/telegram-api"
import { ApiError, describeError } from "@/lib/api/errors"

type Toggle =
  | "remind_task_due"
  | "remind_event_start"
  | "morning_plan"
  | "evening_summary"
  | "remind_habits"
type Lead = "task_due_lead_minutes" | "event_start_lead_minutes"
/** The time of day the habit reminder goes out (#201). */
type At = "habit_reminder_time"
/** A field that can be typed wrong, and so carry an error. */
type Typed = Lead | At
type Reminders = Pick<UserSettings, Toggle | Lead | At>

/** What the form holds: switches as they are, minutes and time as typed. */
type Draft = Partial<Record<Toggle, boolean> & Record<Typed, string>>

const MAX_LEAD = 1440
const LEAD_ERROR = `Enter a whole number of minutes from 1 to ${MAX_LEAD}.`
const TIME_ERROR = "Enter a time, such as 20:00."
/** Said with the plan and the summary: their hours have a card of their own (#367). */
const WORKING_HOURS = (
  <>
    Change them in{" "}
    <a
      href="#working-hours"
      className="text-foreground underline underline-offset-4"
    >
      Working hours
    </a>
    .
  </>
)
const LEADS: Lead[] = ["task_due_lead_minutes", "event_start_lead_minutes"]
const TYPED: Typed[] = [...LEADS, "habit_reminder_time"]
const TOGGLES: Toggle[] = [
  "remind_task_due",
  "remind_event_start",
  "morning_plan",
  "evening_summary",
  "remind_habits",
]
/** Which switch a typed field belongs to. */
const SWITCH_OF: Record<Typed, Toggle> = {
  task_due_lead_minutes: "remind_task_due",
  event_start_lead_minutes: "remind_event_start",
  habit_reminder_time: "remind_habits",
}

/** The minutes typed, or null when they are not 1 to MAX_LEAD. */
function parseLead(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null
  const minutes = Number(text)
  return minutes >= 1 && minutes <= MAX_LEAD ? minutes : null
}

/** The time typed as HH:MM, or null when it is not one. */
function parseTime(text: string): string | null {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : null
}

/** The value to send for a typed field, or null when it is typed wrong. */
function parseTyped(key: Typed, text: string): number | string | null {
  return key === "habit_reminder_time" ? parseTime(text) : parseLead(text)
}

/** "20:00:00" from the server, as the time field shows it. */
function shownTime(saved: string): string {
  return saved.slice(0, 5)
}

/** The server's message for each reminder field it refused (422). */
function serverFieldErrors(error: unknown): Partial<Record<Typed, string>> {
  const errors: Partial<Record<Typed, string>> = {}
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) {
    return errors
  }
  for (const detail of error.details as unknown[]) {
    if (typeof detail !== "object" || detail === null) continue
    const { loc, msg } = detail as { loc?: unknown; msg?: unknown }
    if (!Array.isArray(loc) || loc[0] !== "body") continue
    const field = loc[1] as Typed
    if (TYPED.includes(field) && typeof msg === "string") {
      errors[field] ??= msg
    }
  }
  return errors
}

/**
 * Telegram reminders (#32, #169): before a task's deadline and an event's
 * start, and the plan and the summary of the working day. They come only
 * to a linked Telegram, so until then the form is off and says why.
 */
export function RemindersCard() {
  const titleId = useId()
  const reasonId = useId()
  const settings = useSettings()
  const telegram = useTelegramStatus({ waiting: false })
  const status = telegram.data
  // Why the form is off; null while it is on or the status is still loading.
  const reason = telegram.isError
    ? "Could not check your Telegram link, so reminders can't be changed now."
    : status && !status.linked
      ? status.available
        ? "Connect Telegram above to get reminders."
        : "The Telegram bot is not set up on this server, so reminders are off."
      : null

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          Reminders
        </CardTitle>
        <CardDescription>
          Messages from the TaskFlow bot in Telegram, at the times in your
          working hours and time zone. All reminders are on by default.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {reason && (
          <p id={reasonId} className="text-muted-foreground">
            {reason}
          </p>
        )}
        <QueryState query={settings} errorTitle="Could not load reminders">
          {(data) => (
            <RemindersForm
              saved={data}
              enabled={status?.linked === true}
              // Read out with each control that is off because of it.
              reasonId={reason ? reasonId : undefined}
            />
          )}
        </QueryState>
      </CardContent>
    </Card>
  )
}

function RemindersForm({
  saved,
  enabled,
  reasonId,
}: {
  saved: Reminders
  enabled: boolean
  /** The id of the text saying why the form is off, if it is. */
  reasonId: string | undefined
}) {
  const [draft, setDraft] = useState<Draft>({})
  const [errors, setErrors] = useState<Partial<Record<Typed, string>>>({})
  const [justSaved, setJustSaved] = useState(false)
  const update = useUpdateSettings()
  const inputs = useRef<Partial<Record<Typed, HTMLInputElement | null>>>({})

  const isOn = (key: Toggle) => draft[key] ?? saved[key]
  const savedText = (key: Typed) =>
    key === "habit_reminder_time"
      ? shownTime(saved.habit_reminder_time)
      : String(saved[key])
  const typedText = (key: Typed) => draft[key] ?? savedText(key)
  /** Typed wrong where it is used: its reminder is on. */
  const isInvalid = (key: Typed) =>
    isOn(SWITCH_OF[key]) && parseTyped(key, typedText(key)) === null

  /** The fields that differ from the saved ones, as the server takes them. */
  const changes = (): Partial<Reminders> => {
    const out: Partial<Reminders> = {}
    for (const key of TOGGLES) {
      if (isOn(key) !== saved[key]) out[key] = isOn(key)
    }
    for (const key of LEADS) {
      const minutes = parseLead(typedText(key))
      // Off, its minutes are not used: a bad value there is not sent.
      if (minutes !== null && minutes !== saved[key] && isOn(SWITCH_OF[key])) {
        out[key] = minutes
      }
    }
    const at = parseTime(typedText("habit_reminder_time"))
    if (
      at !== null &&
      at !== savedText("habit_reminder_time") &&
      isOn("remind_habits")
    ) {
      out.habit_reminder_time = at
    }
    return out
  }

  const edit = (patch: Draft) => {
    setDraft((current) => ({ ...current, ...patch }))
    setJustSaved(false)
    setErrors((current) => {
      const next = { ...current }
      for (const key of TYPED) {
        // Edited, or its reminder switched: the error was about another state.
        if (key in patch || SWITCH_OF[key] in patch) delete next[key]
      }
      return next
    })
    if (update.isError) update.reset()
  }

  const dirty = Object.keys(changes()).length > 0 || TYPED.some(isInvalid)

  const save = (event: React.FormEvent) => {
    event.preventDefault()
    const invalid = TYPED.filter(isInvalid)
    if (invalid.length > 0) {
      setErrors(
        Object.fromEntries(
          invalid.map((key) => [
            key,
            key === "habit_reminder_time" ? TIME_ERROR : LEAD_ERROR,
          ])
        )
      )
      inputs.current[invalid[0]]?.focus()
      return
    }
    const submitted = draft
    update.mutate(changes(), {
      onSuccess: () => {
        // What was there when saving leaves the draft (saved, or minutes of
        // a reminder that is off), so a later change made elsewhere shows;
        // edits made while this was saving stay, to be saved next.
        setDraft((current) => {
          const next = { ...current }
          for (const key of Object.keys(next) as (keyof Draft)[]) {
            if (next[key] === submitted[key]) delete next[key]
          }
          return next
        })
        setErrors({})
        setJustSaved(true)
      },
      onError: (error) => {
        const fieldErrors = serverFieldErrors(error)
        setErrors(fieldErrors)
        const first = TYPED.find((key) => fieldErrors[key])
        if (first) inputs.current[first]?.focus()
      },
    })
  }

  const serverFields = serverFieldErrors(update.error)
  const formError =
    update.isError && Object.keys(serverFields).length === 0
      ? describeError(update.error)
      : null

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <FieldGroup className="gap-4">
        <ReminderSwitch
          reasonId={reasonId}
          label="Before a task's deadline"
          description="For tasks in To do or In progress."
          checked={isOn("remind_task_due")}
          disabled={!enabled}
          onChange={(on) => edit({ remind_task_due: on })}
        >
          <LeadField
            reasonId={reasonId}
            label="Minutes before the deadline"
            defaultMinutes={SETTINGS_DEFAULTS.task_due_lead_minutes}
            value={typedText("task_due_lead_minutes")}
            error={errors.task_due_lead_minutes}
            disabled={!enabled || !isOn("remind_task_due")}
            inputRef={(el) => (inputs.current.task_due_lead_minutes = el)}
            onChange={(text) => edit({ task_due_lead_minutes: text })}
          />
        </ReminderSwitch>
        <FieldSeparator />
        <ReminderSwitch
          reasonId={reasonId}
          label="Before an event starts"
          description="For the events in your calendar."
          checked={isOn("remind_event_start")}
          disabled={!enabled}
          onChange={(on) => edit({ remind_event_start: on })}
        >
          <LeadField
            reasonId={reasonId}
            label="Minutes before the event"
            defaultMinutes={SETTINGS_DEFAULTS.event_start_lead_minutes}
            value={typedText("event_start_lead_minutes")}
            error={errors.event_start_lead_minutes}
            disabled={!enabled || !isOn("remind_event_start")}
            inputRef={(el) => (inputs.current.event_start_lead_minutes = el)}
            onChange={(text) => edit({ event_start_lead_minutes: text })}
          />
        </ReminderSwitch>
        <FieldSeparator />
        <ReminderSwitch
          reasonId={reasonId}
          label="Morning plan"
          description={
            <>
              Today's tasks and events when your working day starts, on working
              days. {WORKING_HOURS}
            </>
          }
          checked={isOn("morning_plan")}
          disabled={!enabled}
          onChange={(on) => edit({ morning_plan: on })}
        />
        <FieldSeparator />
        <ReminderSwitch
          reasonId={reasonId}
          label="Evening summary"
          description={
            <>
              What you did and what is left when your working day ends, on
              working days. {WORKING_HOURS}
            </>
          }
          checked={isOn("evening_summary")}
          disabled={!enabled}
          onChange={(on) => edit({ evening_summary: on })}
        />
        <FieldSeparator />
        <ReminderSwitch
          reasonId={reasonId}
          label="Habit reminder"
          description="The habits you haven't marked yet today, every day at this time."
          checked={isOn("remind_habits")}
          disabled={!enabled}
          onChange={(on) => edit({ remind_habits: on })}
        >
          <TimeField
            reasonId={reasonId}
            label="Time of the habit reminder"
            value={typedText("habit_reminder_time")}
            error={errors.habit_reminder_time}
            disabled={!enabled || !isOn("remind_habits")}
            inputRef={(el) => (inputs.current.habit_reminder_time = el)}
            onChange={(text) => edit({ habit_reminder_time: text })}
          />
        </ReminderSwitch>
      </FieldGroup>
      {formError && (
        <Alert variant="destructive">
          <AlertTitle>{formError}</AlertTitle>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          disabled={!enabled || !dirty || update.isPending}
          focusableWhenDisabled
        >
          {update.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          Save
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {justSaved && "Reminders saved"}
        </p>
      </div>
    </form>
  )
}

function ReminderSwitch({
  label,
  description,
  checked,
  disabled,
  reasonId,
  onChange,
  children,
}: {
  label: string
  description: React.ReactNode
  checked: boolean
  disabled: boolean
  reasonId: string | undefined
  onChange(on: boolean): void
  children?: React.ReactNode
}) {
  const id = useId()
  const descriptionId = useId()
  const describedBy = [descriptionId, reasonId].filter(Boolean).join(" ")
  return (
    <div className="flex flex-col gap-3">
      <Field orientation="horizontal" data-disabled={disabled || undefined}>
        <Switch
          id={id}
          checked={checked}
          disabled={disabled}
          aria-describedby={describedBy}
          onCheckedChange={onChange}
        />
        <FieldContent>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <FieldDescription id={descriptionId}>{description}</FieldDescription>
        </FieldContent>
      </Field>
      {children}
    </div>
  )
}

function LeadField({
  label,
  defaultMinutes,
  value,
  error,
  disabled,
  reasonId,
  inputRef,
  onChange,
}: {
  label: string
  /** What a new account has, said beside the field (#360). */
  defaultMinutes: number
  value: string
  error: string | undefined
  disabled: boolean
  reasonId: string | undefined
  inputRef(el: HTMLInputElement | null): void
  onChange(text: string): void
}) {
  const id = useId()
  const errorId = useId()
  const rangeId = useId()
  const defaultId = useId()
  // The error takes the range's place: it says the range too. The default
  // stays, as what to put back.
  const describedBy = [error ? errorId : rangeId, defaultId, reasonId]
    .filter(Boolean)
    .join(" ")
  return (
    <Field
      className="ps-12"
      data-invalid={error ? true : undefined}
      data-disabled={disabled || undefined}
    >
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        ref={inputRef}
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_LEAD}
        step={1}
        className="max-w-28"
        value={value}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <FieldError id={errorId}>{error}</FieldError>
      ) : (
        <FieldDescription id={rangeId}>
          1 to {MAX_LEAD} (a day).
        </FieldDescription>
      )}
      <FieldDescription id={defaultId}>
        Default: {defaultMinutes} minutes.
      </FieldDescription>
    </Field>
  )
}

function TimeField({
  label,
  value,
  error,
  disabled,
  reasonId,
  inputRef,
  onChange,
}: {
  label: string
  value: string
  error: string | undefined
  disabled: boolean
  reasonId: string | undefined
  inputRef(el: HTMLInputElement | null): void
  onChange(text: string): void
}) {
  const id = useId()
  const errorId = useId()
  const hintId = useId()
  const defaultId = useId()
  const describedBy = [error ? errorId : hintId, defaultId, reasonId]
    .filter(Boolean)
    .join(" ")
  return (
    <Field
      className="ps-12"
      data-invalid={error ? true : undefined}
      data-disabled={disabled || undefined}
    >
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        ref={inputRef}
        id={id}
        type="time"
        step={60}
        className="max-w-32"
        value={value}
        disabled={disabled}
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
        Default: {SETTINGS_DEFAULTS.habit_reminder_time}.
      </FieldDescription>
    </Field>
  )
}
