import { useId, useRef, useState } from "react"

import { QueryState } from "@/components/query-state"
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
} from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { useSettings } from "@/features/calendar/api"
import { useUpdateSettings } from "@/features/settings/settings-api"
import { describeError } from "@/lib/api/errors"
import { browserTimezone, sameZone } from "@/lib/timezone"

/**
 * The zones to choose from: the browser's IANA list and this device's zone,
 * plus UTC, which the browser's list leaves out, and the `kept` names (the
 * saved and the chosen zone), which may be names the browser does not list.
 * A browser name for the same zone as a kept one (Europe/Kiev next to a
 * saved Europe/Kyiv) is left out, so a zone is offered once. The server
 * checks the choice against its own list.
 */
function timezoneOptions(kept: string[], device: string): string[] {
  const offered = [...Intl.supportedValuesOf("timeZone"), device].filter(
    (zone) => !kept.some((name) => name !== zone && sameZone(name, zone))
  )
  return [...new Set([...offered, "UTC", ...kept])].sort()
}

/** "America/Argentina/Buenos_Aires" as a person writes it. */
function zoneLabel(zone: string): string {
  return zone.replaceAll("_", " ")
}

/**
 * The user's timezone (PATCH /users/me/settings). It decides where their
 * day starts and ends: today's habit marks and streaks, the dashboard,
 * analytics periods and reminders all count from it.
 */
export function TimezoneCard() {
  const titleId = useId()
  const settings = useSettings()

  return (
    <Card role="region" aria-labelledby={titleId} className="max-w-2xl">
      <CardHeader>
        <CardTitle id={titleId} role="heading" aria-level={2}>
          Time zone
        </CardTitle>
        <CardDescription>
          Your day starts at midnight here: habits, analytics, the dashboard and
          reminders follow it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState query={settings} errorTitle="Could not load the time zone">
          {(data) => <TimezoneForm saved={data.timezone} />}
        </QueryState>
      </CardContent>
    </Card>
  )
}

function TimezoneForm({ saved }: { saved: string }) {
  const selectId = useId()
  const errorId = useId()
  const descriptionId = useId()
  // null: nothing chosen since the last save, the saved zone is shown.
  const [draft, setDraft] = useState<string | null>(null)
  const [justSaved, setJustSaved] = useState(false)
  const saveButton = useRef<HTMLButtonElement>(null)
  const update = useUpdateSettings()
  const device = browserTimezone()
  const chosen = draft ?? saved
  const options = timezoneOptions([saved, chosen], device)

  const choose = (zone: string) => {
    setDraft(zone)
    setJustSaved(false)
    if (update.isError) update.reset()
  }

  const save = (event: React.FormEvent) => {
    event.preventDefault()
    const submitted = chosen
    update.mutate(
      { timezone: submitted },
      {
        onSuccess: () => {
          // A zone chosen while this one was saving stays, to be saved next.
          setDraft((current) => (current === submitted ? null : current))
          setJustSaved(true)
        },
      }
    )
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <FieldGroup className="gap-3">
        <Field data-invalid={update.isError || undefined}>
          <FieldLabel htmlFor={selectId}>Time zone</FieldLabel>
          <NativeSelect
            id={selectId}
            className="w-full sm:w-80"
            value={chosen}
            aria-invalid={update.isError || undefined}
            aria-describedby={update.isError ? errorId : descriptionId}
            onChange={(event) => choose(event.target.value)}
          >
            {options.map((zone) => (
              <NativeSelectOption key={zone} value={zone}>
                {zoneLabel(zone)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {update.isError ? (
            <FieldError id={errorId}>{describeError(update.error)}</FieldError>
          ) : (
            <FieldDescription id={descriptionId}>
              Zones are named by region and city, such as Europe/Kyiv.
            </FieldDescription>
          )}
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={saveButton}
          type="submit"
          disabled={chosen === saved || update.isPending}
          focusableWhenDisabled
        >
          {update.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          Save
        </Button>
        {/* Another name for the chosen zone is the same zone (#185). */}
        {!sameZone(device, chosen) && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              choose(device)
              // This button goes away with the choice: focus moves on to
              // saving it instead of falling to <body>.
              saveButton.current?.focus()
            }}
          >
            Use this device's time zone ({zoneLabel(device)})
          </Button>
        )}
        <p role="status" className="text-sm text-muted-foreground">
          {justSaved && "Time zone saved"}
        </p>
      </div>
    </form>
  )
}
