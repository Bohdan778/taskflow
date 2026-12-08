import { cn } from "cn"
import { BotIcon, PlusIcon } from "lucide-react"
import { useId, useRef, useState, type FormEvent } from "react"
import { Link } from "react-router"

import { Button, buttonVariants } from "@/components/ui/button"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { addDaysTo, fromLocalInput, today } from "@/features/calendar/dates"
import type { Dashboard } from "@/features/dashboard/api"
import { DashboardCard } from "@/features/dashboard/dashboard-card"
import { useCreateTask } from "@/features/tasks/api"
import { DEFAULT_PRIORITY } from "@/features/tasks/board"
import { describeError } from "@/lib/api/errors"

/** tasks.title is String(200) on the server. */
const TITLE_MAX = 200

type Due = "" | "today" | "tomorrow"

/**
 * The due time a choice means: 23:59 of that day in the user's timezone, as
 * the bot's /add gives a date without a time. Today is taken now, not from
 * the dashboard (data.date): a page left open past midnight would give a
 * task due yesterday.
 */
function dueAt(due: Due, tz: string): string | undefined {
  if (!due) return undefined
  const day = due === "today" ? today(tz) : addDaysTo(today(tz), 1)
  return fromLocalInput(`${day}T23:59`, tz)!.toISOString()
}

/**
 * A title and Enter creates a task in To do; the field empties for the next
 * one and the due choice stays. The dashboard reloads with it (useCreateTask
 * reloads every tasks query).
 */
export function QuickAddCard({ data }: { data: Dashboard }) {
  const [title, setTitle] = useState("")
  const [due, setDue] = useState<Due>("")
  // Read out once a task is added: the field just empties.
  const [announcement, setAnnouncement] = useState("")
  const create = useCreateTask()
  const input = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const dueId = useId()
  const errorId = useId()

  function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = title.trim()
    if (!trimmed || create.isPending) {
      input.current?.focus()
      return
    }
    const due_at = dueAt(due, data.timezone)
    create.mutate(
      { title: trimmed, priority: DEFAULT_PRIORITY, ...(due_at && { due_at }) },
      {
        onSuccess: (created) => {
          setAnnouncement(`Added "${created.title}"`)
          setTitle("")
          input.current?.focus()
        },
      }
    )
  }

  return (
    <DashboardCard title="Quick add" description="A new task goes to To do.">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <FieldGroup className="gap-3">
          <Field data-invalid={create.isError || undefined}>
            <FieldLabel htmlFor={titleId}>Task title</FieldLabel>
            <Input
              ref={input}
              id={titleId}
              value={title}
              maxLength={TITLE_MAX}
              autoComplete="off"
              aria-invalid={create.isError || undefined}
              aria-describedby={create.isError ? errorId : undefined}
              onChange={(event) => {
                setTitle(event.target.value)
                setAnnouncement("")
                if (create.isError) create.reset()
              }}
            />
            {create.isError && (
              <FieldError id={errorId}>
                {describeError(create.error)}
              </FieldError>
            )}
          </Field>
          <Field>
            <FieldLabel htmlFor={dueId}>Due</FieldLabel>
            <NativeSelect
              id={dueId}
              value={due}
              onChange={(event) => setDue(event.target.value as Due)}
            >
              <NativeSelectOption value="">No date</NativeSelectOption>
              <NativeSelectOption value="today">Today</NativeSelectOption>
              <NativeSelectOption value="tomorrow">Tomorrow</NativeSelectOption>
            </NativeSelect>
          </Field>
        </FieldGroup>
        <Button
          type="submit"
          className="self-start"
          disabled={create.isPending}
        >
          {create.isPending ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : (
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
          )}
          Add task
        </Button>
      </form>
      {/* Always there: a live region must exist before its text changes. */}
      <p role="status" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </DashboardCard>
  )
}

/** The way to the assistant; a stub until Phase 5 (#33–#37). */
export function AssistantCard() {
  return (
    <DashboardCard title="AI Assistant">
      <p className="text-sm text-muted-foreground">
        Coming soon: ask about your tasks and plan your day.
      </p>
      <Link
        to="/assistant"
        className={cn(buttonVariants({ variant: "outline" }), "self-start")}
      >
        <BotIcon data-icon="inline-start" aria-hidden="true" />
        Open assistant
      </Link>
    </DashboardCard>
  )
}
