import { describe, expect, it } from "vitest"

import {
  changes,
  formatDuration,
  formValues,
  validate,
  type FormValues,
} from "@/features/tasks/task-form"
import { task } from "@/test/tasks"

const KYIV = "Europe/Kyiv"

const full = task({
  id: 5,
  title: "Write report",
  description: "Q4 numbers",
  status: "in_progress",
  priority: 2,
  due_at: "2026-12-10T08:00:00Z",
  project_id: 7,
  estimated_duration: 90,
})

describe("formValues", () => {
  it("shows every field of the task, times in the timezone", () => {
    expect(formValues(full, KYIV)).toEqual({
      title: "Write report",
      description: "Q4 numbers",
      status: "in_progress",
      priority: "2",
      due: "2026-12-10T10:00",
      projectId: "7",
      estimate: "90",
    })
  })

  it("leaves empty what the task does not have", () => {
    expect(formValues(task({ id: 6, title: "Bare" }), KYIV)).toMatchObject({
      description: "",
      due: "",
      projectId: "",
      estimate: "",
    })
  })
})

describe("changes", () => {
  const initial = formValues(full, KYIV)
  const edit = (values: Partial<FormValues>) =>
    changes(full, { ...initial, ...values }, initial, KYIV)

  it("is empty when nothing was edited", () => {
    expect(edit({})).toEqual({})
  })

  it("sends only the edited field, trimmed", () => {
    expect(edit({ title: "  New title " })).toEqual({ title: "New title" })
  })

  it("does not resend the project of a task in an archived project", () => {
    // The server refuses an archived project_id with 409, even an unchanged one.
    expect(edit({ priority: "1" })).toEqual({ priority: 1 })
  })

  it("leaves an untouched description with spaces as it is", () => {
    const spaced = { ...full, description: "  indented\n" }
    const shown = formValues(spaced, KYIV)
    expect(changes(spaced, { ...shown, priority: "1" }, shown, KYIV)).toEqual({
      priority: 1,
    })
  })

  it("sends an edited description trimmed", () => {
    expect(edit({ description: "  new  " })).toEqual({ description: "new" })
  })

  it("clears the description, the deadline, the project and the estimate", () => {
    expect(
      edit({ description: "  ", due: "", projectId: "", estimate: "" })
    ).toEqual({
      description: null,
      due_at: null,
      project_id: null,
      estimated_duration: null,
    })
  })

  it("sends a new deadline as an instant, read in the timezone", () => {
    expect(edit({ due: "2026-12-11T09:30" })).toEqual({
      due_at: "2026-12-11T07:30:00.000Z",
    })
  })

  it("sends the status, project and estimate as the API takes them", () => {
    expect(edit({ status: "done", projectId: "8", estimate: "45" })).toEqual({
      status: "done",
      project_id: 8,
      estimated_duration: 45,
    })
  })
})

describe("validate", () => {
  const ok = formValues(full, KYIV)

  it("accepts the task as it is", () => {
    expect(validate(ok, KYIV)).toEqual({})
  })

  it("needs a title of at most 200 characters", () => {
    expect(validate({ ...ok, title: "   " }, KYIV).title).toBe("Enter a title.")
    expect(validate({ ...ok, title: "x".repeat(201) }, KYIV).title).toBe(
      "Keep the title to 200 characters."
    )
  })

  it("needs a real date and time for a deadline", () => {
    expect(validate({ ...ok, due: "2026-02-30T10:00" }, KYIV).due).toBe(
      "Enter a valid date and time."
    )
  })

  it.each(["0", "-5", "1.5", "abc"])(
    "refuses %s minutes as an estimate",
    (estimate) => {
      expect(validate({ ...ok, estimate }, KYIV).estimate).toBe(
        "Enter a whole number of minutes, more than 0."
      )
    }
  )
})

describe("formatDuration", () => {
  it.each([
    [45, "45 min"],
    [60, "1 h"],
    [90, "1 h 30 min"],
    [120, "2 h"],
  ])("%i minutes read %s", (minutes, text) => {
    expect(formatDuration(minutes)).toBe(text)
  })
})
