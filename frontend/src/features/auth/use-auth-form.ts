import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
} from "react"

/** Checks one field; gets every field's value too, for checks that compare
 * fields (a repeated password). */
type Validator = (
  value: string,
  values: Record<string, string>
) => string | null
type Errors<F extends string> = Partial<Record<F, string>>

/**
 * Values and errors for a small form of text fields.
 *
 * When errors show: a field is checked when the user leaves it with something
 * typed (an untouched empty field is not an error yet), every field is checked
 * on submit, and a field that shows an error is re-checked as the user types,
 * so the message goes away once it is fixed. `rechecks` names fields whose
 * shown error depends on another field: typing in `new_password` re-checks a
 * shown error of `confirm_password` too.
 */
export function useAuthForm<F extends string>(
  validators: Record<F, Validator>,
  initial: Partial<Record<F, string>> = {},
  {
    rechecks = {},
  }: { rechecks?: Partial<Record<NoInfer<F>, NoInfer<F>[]>> } = {}
) {
  const names = Object.keys(validators) as F[]
  const [values, setValues] = useState(
    () =>
      Object.fromEntries(
        names.map((name) => [name, initial[name] ?? ""])
      ) as Record<F, string>
  )
  const [errors, setErrors] = useState<Errors<F>>({})
  const inputs = useRef<Partial<Record<F, HTMLInputElement | null>>>({})

  function check(name: F, value: string) {
    const next = { ...values, [name]: value }
    setErrors((prev) => ({
      ...prev,
      [name]: validators[name](value, next) ?? undefined,
    }))
  }

  /** Re-checks the shown errors that depend on `name`, given its new value. */
  function recheckLinked(name: F, value: string) {
    const next = { ...values, [name]: value }
    for (const other of rechecks[name] ?? []) {
      if (!errors[other]) continue
      setErrors((prev) => ({
        ...prev,
        [other]: validators[other](next[other], next) ?? undefined,
      }))
    }
  }

  // Focus moves after the errors render, so the field is announced already
  // marked invalid and described by its message. A new object each time, so
  // the same field can be focused again on the next failed submit.
  const [focusRequest, setFocusRequest] = useState<{ name: F } | null>(null)
  useEffect(() => {
    if (focusRequest) inputs.current[focusRequest.name]?.focus()
  }, [focusRequest])

  /** Shows these errors and moves focus to the first field that has one. */
  function showErrors(next: Errors<F>) {
    setErrors(next)
    const first = names.find((name) => next[name])
    if (first) setFocusRequest({ name: first })
  }

  /** Checks every field; returns true when the form can be sent. */
  function validateAll(): boolean {
    const next: Errors<F> = {}
    for (const name of names) {
      const error = validators[name](values[name], values)
      if (error) next[name] = error
    }
    showErrors(next)
    return Object.keys(next).length === 0
  }

  /**
   * Props for the field's input. Its error element gets the id
   * `${name}-error`; `hintId` names a hint that describes the field while
   * there is no error.
   */
  function field(name: F, { hintId }: { hintId?: string } = {}) {
    const error = errors[name]
    return {
      id: name,
      name,
      value: values[name],
      "aria-invalid": error ? true : undefined,
      "aria-describedby": error ? `${name}-error` : hintId,
      ref: (input: HTMLInputElement | null) => {
        inputs.current[name] = input
      },
      onChange(event: ChangeEvent<HTMLInputElement>) {
        const { value } = event.target
        setValues((prev) => ({ ...prev, [name]: value }))
        if (error) check(name, value)
        recheckLinked(name, value)
      },
      onBlur(event: FocusEvent<HTMLInputElement>) {
        // A shown error is kept current by onChange. Checking again here
        // would replace a server error (such as "already exists") with the
        // client's verdict as soon as the user clicks anything else.
        if (!error && event.target.value !== "") {
          check(name, event.target.value)
        }
      },
    }
  }

  return { values, errors, field, validateAll, showErrors }
}
