import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react"
import { cn } from "cn"

import { Alert, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formErrorFrom } from "@/features/auth/validation"
import {
  useCreateHabit,
  useDeleteHabit,
  useUpdateHabit,
  type Habit,
  type HabitCreate,
} from "@/features/habits/api"
import {
  COLORS,
  HabitBadge,
  ICONS,
  type HabitColor,
  type HabitIcon,
} from "@/features/habits/habit-look"
import { MONDAY_TO_FRIDAY, WEEKDAYS } from "@/features/habits/schedule"
import type { components } from "@/lib/api"
import { descriptionError } from "@/lib/limits"

// The same limit as HabitCreate in app/modules/habits/schemas.py.
const NAME_MAX = 100

function nameErrorOf(name: string): string | undefined {
  if (!name) return "Enter a name."
  // By characters, as the server counts them: an emoji is one, not two.
  if ([...name].length > NAME_MAX) {
    return `Keep the name to ${NAME_MAX} characters.`
  }
}

type DeleteHabitDialogProps = {
  /** The habit to delete; null while the dialog is closed. */
  habit: Habit | null
  /** Where focus goes once it is deleted: its card is gone. */
  heading: RefObject<HTMLElement | null>
  onClose(): void
  onDeleted(name: string): void
}

/** Asks before a habit and its marks are deleted. */
export function DeleteHabitDialog({
  habit,
  heading,
  onClose,
  onDeleted,
}: DeleteHabitDialogProps) {
  const remove = useDeleteHabit()
  const [error, setError] = useState<string | null>(null)
  const deleted = useRef(false)

  // Reset when the next dialog opens, not when this one closes: finalFocus
  // reads it after that.
  useEffect(() => {
    if (habit) deleted.current = false
  }, [habit])

  function close() {
    setError(null)
    onClose()
  }

  function confirm({ id, name }: Habit) {
    setError(null)
    remove.mutate(id, {
      onSuccess: () => {
        deleted.current = true
        close()
        onDeleted(name)
      },
      onError: (failed) => setError(formErrorFrom(failed)),
    })
  }

  return (
    <AlertDialog
      open={habit !== null}
      onOpenChange={(open) => !open && !remove.isPending && close()}
    >
      <AlertDialogContent
        className="touch-targets"
        finalFocus={() => (deleted.current ? heading.current : true)}
      >
        {habit && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete "{habit.name}"?</AlertDialogTitle>
              <AlertDialogDescription>
                Its marks and streaks are deleted too.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error && (
              <Alert variant="destructive">
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Keep habit</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => confirm(habit)}
              >
                {remove.isPending && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                Delete habit
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}

type Frequency = components["schemas"]["HabitFrequency"]
type TimeOfDay = components["schemas"]["HabitTimeOfDay"]

// The same limit as WEEKLY_COUNT_MAX in app/modules/habits/models.py.
const WEEKLY_COUNT_MAX = 6
// The marks a day may need (TARGET_MAX in app/modules/habits/models.py).
const TARGET_MAX = 100

/** Why the marks a day are not a whole number from 1 to TARGET_MAX. */
function targetErrorOf(value: string): string | undefined {
  const target = Number(value)
  return value.trim() !== "" &&
    Number.isInteger(target) &&
    target >= 1 &&
    target <= TARGET_MAX
    ? undefined
    : `Enter a whole number from 1 to ${TARGET_MAX}.`
}

/** The mask's bits as "0".."6" for the day toggles, and back. */
const daysOf = (mask: number) =>
  WEEKDAYS.map((_, bit) => String(bit)).filter((bit) => (mask >> +bit) & 1)
const maskOf = (days: string[]) =>
  days.reduce((mask, bit) => mask | (1 << +bit), 0)

/**
 * A choice of swatches or icons as radio buttons: one tab stop, arrows move
 * between them, and the name of each is read.
 */
function LookChoice<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string
  name: string
  value: T | null
  options: { value: T; label: string; look: React.ReactNode }[]
  onChange(value: T | null): void
}) {
  const all: { value: T | null; label: string; look: React.ReactNode }[] = [
    {
      value: null,
      label: "None",
      look: <HabitBadge color={null} icon={null} className="size-8" />,
    },
    ...options,
  ]
  return (
    <FieldSet className="gap-2">
      <FieldLegend variant="label">{legend}</FieldLegend>
      <div className="flex flex-wrap gap-1.5">
        {all.map((option) => (
          <label
            key={option.value ?? "none"}
            title={option.label}
            className="relative flex size-11 cursor-pointer items-center justify-center rounded-full"
          >
            <input
              type="radio"
              name={name}
              className="peer sr-only"
              aria-label={option.label}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span
              className={cn(
                "flex rounded-full ring-offset-2 ring-offset-background",
                "peer-checked:ring-2 peer-checked:ring-foreground",
                "peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50"
              )}
            >
              {option.look}
            </span>
          </label>
        ))}
      </div>
    </FieldSet>
  )
}

type HabitDialogProps = {
  /** The habit to edit; a new habit if not given. */
  habit?: Habit
  onClose(): void
  onSaved(name: string): void
}

/**
 * A habit's name, description, how often and when it is done, and its
 * colour and icon (#263): a new habit, or the given one to edit.
 */
export function HabitDialog({ habit, onClose, onSaved }: HabitDialogProps) {
  const id = useId()
  const [name, setName] = useState(habit?.name ?? "")
  const [description, setDescription] = useState(habit?.description ?? "")
  const [frequency, setFrequency] = useState<Frequency>(
    habit?.frequency_type ?? "daily"
  )
  const [timesAWeek, setTimesAWeek] = useState(
    habit?.frequency_type === "weekly_count" ? habit.frequency_value! : 3
  )
  const [days, setDays] = useState<string[]>(
    daysOf(
      habit?.frequency_type === "weekdays"
        ? habit.frequency_value!
        : MONDAY_TO_FRIDAY
    )
  )
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>(
    habit?.time_of_day ?? "anytime"
  )
  const [target, setTarget] = useState(String(habit?.target ?? 1))
  const [color, setColor] = useState<HabitColor | null>(habit?.color ?? null)
  const [icon, setIcon] = useState<HabitIcon | null>(habit?.icon ?? null)
  const [nameError, setNameError] = useState<string>()
  const [descriptionErr, setDescriptionErr] = useState<string>()
  const [daysError, setDaysError] = useState<string>()
  const [targetError, setTargetError] = useState<string>()
  const [formError, setFormError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const daysRef = useRef<HTMLDivElement>(null)
  const targetRef = useRef<HTMLInputElement>(null)
  const create = useCreateHabit()
  const update = useUpdateHabit()
  const pending = create.isPending || update.isPending

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    const error = nameErrorOf(name.trim())
    const noDays =
      frequency === "weekdays" && days.length === 0
        ? "Pick at least one day."
        : undefined
    const badTarget = targetErrorOf(target)
    const longDescription = descriptionError(description.trim())
    setNameError(error)
    setDescriptionErr(longDescription)
    setDaysError(noDays)
    setTargetError(badTarget)
    if (error) {
      nameRef.current?.focus()
      return
    }
    if (longDescription) {
      descriptionRef.current?.focus()
      return
    }
    if (noDays) {
      daysRef.current?.querySelector("button")?.focus()
      return
    }
    if (badTarget) {
      targetRef.current?.focus()
      return
    }
    const fields = {
      name: name.trim(),
      frequency_type: frequency,
      frequency_value:
        frequency === "weekly_count"
          ? timesAWeek
          : frequency === "weekdays"
            ? maskOf(days)
            : null,
      time_of_day: timeOfDay,
      target: Number(target),
      color,
      icon,
    }
    const done = {
      onSuccess: (saved: { name: string }) => onSaved(saved.name),
      onError: (failed: unknown) => setFormError(formErrorFrom(failed)),
    }
    if (habit) {
      update.mutate(
        {
          id: habit.id,
          body: { ...fields, description: description.trim() || null },
        },
        done
      )
    } else {
      const body: HabitCreate = { ...fields }
      if (description.trim()) body.description = description.trim()
      create.mutate(body, done)
    }
  }

  return (
    <Dialog
      open
      // Not while saving: the outcome would be lost with the dialog, and the
      // habit could be sent again.
      onOpenChange={(open) => !open && !pending && onClose()}
    >
      <DialogContent
        initialFocus={nameRef}
        className="max-h-[calc(100dvh-2rem)] touch-targets overflow-y-auto sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>{habit ? "Edit habit" : "New habit"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FieldGroup>
            {formError && (
              <Alert variant="destructive">
                <AlertTitle>{formError}</AlertTitle>
              </Alert>
            )}
            <Field data-invalid={!!nameError || undefined}>
              <FieldLabel htmlFor="habit-name">Name</FieldLabel>
              <Input
                id="habit-name"
                ref={nameRef}
                value={name}
                autoComplete="off"
                aria-invalid={!!nameError || undefined}
                aria-describedby={nameError ? "habit-name-error" : undefined}
                onChange={(e) => setName(e.target.value)}
              />
              <FieldError id="habit-name-error">{nameError}</FieldError>
            </Field>
            <Field data-invalid={!!descriptionErr || undefined}>
              <FieldLabel htmlFor="habit-description">Description</FieldLabel>
              <Textarea
                id="habit-description"
                // Grows with the text up to 16rem, then scrolls: a long description
                // would push the save button off the screen (#253).
                className="max-h-64"
                ref={descriptionRef}
                value={description}
                aria-invalid={!!descriptionErr || undefined}
                aria-describedby={
                  descriptionErr ? "habit-description-error" : undefined
                }
                onChange={(e) => setDescription(e.target.value)}
              />
              <FieldError id="habit-description-error">
                {descriptionErr}
              </FieldError>
            </Field>
            <div className="flex flex-wrap gap-4">
              <Field className="w-auto">
                <FieldLabel htmlFor={`${id}-frequency`}>How often</FieldLabel>
                <NativeSelect
                  id={`${id}-frequency`}
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as Frequency)}
                >
                  <NativeSelectOption value="daily">
                    Every day
                  </NativeSelectOption>
                  <NativeSelectOption value="weekly_count">
                    Times a week
                  </NativeSelectOption>
                  <NativeSelectOption value="weekdays">
                    On set days
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              {frequency === "weekly_count" && (
                <Field className="w-auto">
                  <FieldLabel htmlFor={`${id}-times`}>Times a week</FieldLabel>
                  <NativeSelect
                    id={`${id}-times`}
                    value={String(timesAWeek)}
                    onChange={(e) => setTimesAWeek(Number(e.target.value))}
                  >
                    {Array.from({ length: WEEKLY_COUNT_MAX }, (_, i) => (
                      <NativeSelectOption key={i} value={String(i + 1)}>
                        {i + 1}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              <Field className="w-auto">
                <FieldLabel htmlFor={`${id}-time`}>Time of day</FieldLabel>
                <NativeSelect
                  id={`${id}-time`}
                  value={timeOfDay}
                  onChange={(e) => setTimeOfDay(e.target.value as TimeOfDay)}
                >
                  <NativeSelectOption value="morning">
                    Morning
                  </NativeSelectOption>
                  <NativeSelectOption value="evening">
                    Evening
                  </NativeSelectOption>
                  <NativeSelectOption value="anytime">
                    Anytime
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
            </div>
            {frequency === "weekdays" && (
              <Field data-invalid={!!daysError || undefined}>
                <FieldLabel id={`${id}-days`}>Days</FieldLabel>
                <ToggleGroup
                  ref={daysRef}
                  aria-labelledby={`${id}-days`}
                  aria-describedby={daysError ? `${id}-days-error` : undefined}
                  multiple
                  variant="outline"
                  size="sm"
                  value={days}
                  onValueChange={(values: string[]) => setDays(values)}
                  className="flex-wrap"
                >
                  {WEEKDAYS.map((day, bit) => (
                    <ToggleGroupItem
                      key={day.short}
                      value={String(bit)}
                      aria-label={day.long}
                    >
                      {day.short}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <FieldError id={`${id}-days-error`}>{daysError}</FieldError>
              </Field>
            )}
            <Field data-invalid={!!targetError || undefined} className="w-auto">
              <FieldLabel htmlFor={`${id}-target`}>Times a day</FieldLabel>
              <Input
                ref={targetRef}
                id={`${id}-target`}
                type="number"
                inputMode="numeric"
                min={1}
                max={TARGET_MAX}
                step={1}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                aria-invalid={!!targetError || undefined}
                aria-describedby={
                  targetError
                    ? `${id}-target-hint ${id}-target-error`
                    : `${id}-target-hint`
                }
                className="w-24"
              />
              <FieldDescription id={`${id}-target-hint`}>
                More than 1 makes a counter you mark one at a time, like 8
                glasses of water.
              </FieldDescription>
              <FieldError id={`${id}-target-error`}>{targetError}</FieldError>
            </Field>
            <LookChoice<HabitColor>
              legend="Colour"
              name={`${id}-color`}
              value={color}
              onChange={setColor}
              options={COLORS.map((option) => ({
                value: option.value,
                label: option.label,
                look: (
                  <HabitBadge
                    color={option.value}
                    icon={icon}
                    className="size-8"
                  />
                ),
              }))}
            />
            <LookChoice<HabitIcon>
              legend="Icon"
              name={`${id}-icon`}
              value={icon}
              onChange={setIcon}
              options={ICONS.map((option) => ({
                value: option.value,
                label: option.label,
                look: (
                  <HabitBadge
                    color={color}
                    icon={option.value}
                    className="size-8"
                  />
                ),
              }))}
            />
          </FieldGroup>
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline" disabled={pending} />
              }
            >
              Cancel
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {pending && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {habit ? "Save habit" : "Create habit"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
