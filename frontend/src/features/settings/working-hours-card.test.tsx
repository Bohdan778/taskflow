import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import { kyivSettings } from "@/test/calendar"
import {
  apiError,
  json,
  renderApp,
  stubApi,
  testUser,
  type Handler,
} from "@/test/render-app"

type Telegram = { available: boolean; linked: boolean }

/**
 * The settings API over settings it keeps, as the server would. With a
 * gate, a PATCH answers only once the gate opens, so a test can edit the
 * form while a save is still on its way.
 */
function stubHours(
  options: { telegram?: Telegram; patch?: Handler; gate?: Promise<void> } = {}
) {
  const telegram = options.telegram ?? { available: true, linked: true }
  let saved = { ...kyivSettings }
  const patched: Record<string, unknown>[] = []
  stubApi({
    "GET /api/v1/users/me": () => json(200, testUser),
    "GET /api/v1/telegram": () =>
      json(200, {
        ...telegram,
        username: telegram.linked ? "artem" : null,
        linked_at: telegram.linked ? "2026-12-07T10:00:00Z" : null,
      }),
    "GET /api/v1/users/me/settings": () => json(200, saved),
    "PATCH /api/v1/users/me/settings": async (request) => {
      const body = (await request.json()) as Record<string, unknown>
      patched.push(body)
      await options.gate
      if (options.patch) return options.patch(request)
      saved = { ...saved, ...body }
      return json(200, saved)
    },
  })
  return { patched }
}

async function renderHours() {
  renderApp("/settings", { token: "tok" })
  const region = await screen.findByRole("region", { name: "Working hours" })
  await within(region).findByLabelText("Start of the working day")
  return region
}

const start = (r: HTMLElement) =>
  within(r).getByLabelText("Start of the working day")
const end = (r: HTMLElement) =>
  within(r).getByLabelText("End of the working day")
const days = (r: HTMLElement) =>
  within(r).getByRole("group", { name: "Working days" })
const day = (r: HTMLElement, name: string) =>
  within(r).getByRole("button", { name })
const saveButton = (r: HTMLElement) =>
  within(r).getByRole("button", { name: "Save" })

async function setTime(
  user: ReturnType<typeof userEvent.setup>,
  input: HTMLElement,
  value: string
) {
  await user.clear(input)
  await user.type(input, value)
}

/** A gate for stubHours and the function that opens it. */
function gate() {
  let open = () => {}
  const closed = new Promise<void>((resolve) => (open = resolve))
  return { closed, open }
}

const WEEK = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]

describe("Working hours card", () => {
  it("shows the saved hours, with nothing to save yet", async () => {
    stubHours()
    const region = await renderHours()

    expect(start(region)).toHaveValue("09:00")
    expect(end(region)).toHaveValue("18:00")
    expect(start(region)).toHaveAttribute("type", "time")
    for (const name of WEEK.slice(0, 5)) {
      expect(day(region, name)).toHaveAttribute("aria-pressed", "true")
    }
    for (const name of WEEK.slice(5)) {
      expect(day(region, name)).toHaveAttribute("aria-pressed", "false")
    }
    expect(saveButton(region)).toHaveAttribute("aria-disabled", "true")
    // The default always, so a changed value can be put back (#360).
    expect(start(region)).toHaveAccessibleDescription(
      "In your time zone. Default: 09:00."
    )
    expect(end(region)).toHaveAccessibleDescription(
      "In your time zone. Default: 18:00."
    )
    expect(days(region)).toHaveAccessibleDescription(
      "Default: Monday to Friday."
    )
  })

  it("saves only what changed", async () => {
    const user = userEvent.setup()
    const { patched } = stubHours()
    const region = await renderHours()

    await setTime(user, end(region), "17:30")
    await user.click(day(region, "Saturday"))
    await user.click(saveButton(region))

    await waitFor(() => expect(patched).toHaveLength(1))
    expect(patched[0]).toEqual({
      work_day_end: "17:30",
      work_days: [1, 2, 3, 4, 5, 6],
    })
    expect(await within(region).findByText("Working hours saved")).toBeVisible()
  })

  it("accepts a day that ends at midnight", async () => {
    const user = userEvent.setup()
    const { patched } = stubHours()
    const region = await renderHours()

    await setTime(user, start(region), "16:00")
    await setTime(user, end(region), "00:00")
    await user.click(saveButton(region))

    await waitFor(() => expect(patched).toHaveLength(1))
    expect(patched[0]).toEqual({
      work_day_start: "16:00",
      work_day_end: "00:00",
    })
    expect(end(region)).not.toHaveAttribute("aria-invalid")
  })

  it("refuses an end before the start", async () => {
    const user = userEvent.setup()
    const { patched } = stubHours()
    const region = await renderHours()

    await setTime(user, end(region), "08:00")
    await user.click(saveButton(region))

    expect(end(region)).toHaveAttribute("aria-invalid", "true")
    expect(end(region)).toHaveAccessibleDescription(
      "The working day must end after it starts, or at 00:00 (midnight). Default: 18:00."
    )
    expect(end(region)).toHaveFocus()
    expect(patched).toEqual([])
  })

  it("asks for a time when one is cleared", async () => {
    const user = userEvent.setup()
    const { patched } = stubHours()
    const region = await renderHours()

    await user.clear(start(region))
    await user.click(saveButton(region))

    expect(start(region)).toHaveAttribute("aria-invalid", "true")
    expect(start(region)).toHaveAccessibleDescription(
      "Enter a time, such as 09:00. Default: 09:00."
    )
    expect(start(region)).toHaveFocus()
    expect(patched).toEqual([])
  })

  it("asks for at least one working day", async () => {
    const user = userEvent.setup()
    const { patched } = stubHours()
    const region = await renderHours()

    for (const name of WEEK.slice(0, 5)) await user.click(day(region, name))
    await user.click(saveButton(region))

    expect(days(region)).toHaveAccessibleDescription(
      "Choose at least one working day. Default: Monday to Friday."
    )
    // Focus lands on a day, not the group: the day itself says why (#377
    // review), as a group's description is not always read on entering it.
    expect(day(region, "Monday")).toHaveFocus()
    expect(day(region, "Monday")).toHaveAccessibleDescription(
      "Choose at least one working day."
    )
    expect(patched).toEqual([])
  })

  it("shows the server's refusal by the field", async () => {
    const user = userEvent.setup()
    stubHours({
      patch: () =>
        json(422, {
          error: {
            code: "validation_error",
            message: "Request validation failed",
            details: [
              {
                loc: ["body", "work_days"],
                msg: "List should have at least 1 item",
              },
            ],
          },
        }),
    })
    const region = await renderHours()

    await user.click(day(region, "Sunday"))
    await user.click(saveButton(region))

    await waitFor(() =>
      expect(days(region)).toHaveAccessibleDescription(
        "List should have at least 1 item Default: Monday to Friday."
      )
    )
  })

  it("shows the server's order refusal by End", async () => {
    const user = userEvent.setup()
    const message =
      "work_day_end must be after work_day_start, or 00:00 for the end of the day"
    stubHours({ patch: () => apiError(422, "validation_error", message) })
    const region = await renderHours()

    await setTime(user, end(region), "17:00")
    await user.click(saveButton(region))

    await waitFor(() =>
      expect(end(region)).toHaveAccessibleDescription(
        `${message} Default: 18:00.`
      )
    )
    expect(end(region)).toHaveAttribute("aria-invalid", "true")
    // Focus goes where the refusal is said, as with the form's own check.
    expect(end(region)).toHaveFocus()
  })

  it("shows a failed save that is not a refusal above Save", async () => {
    const user = userEvent.setup()
    stubHours({
      patch: () => apiError(500, "internal_error", "Something broke here."),
    })
    const region = await renderHours()

    await setTime(user, end(region), "17:00")
    await user.click(saveButton(region))

    expect(await within(region).findByRole("alert")).toHaveTextContent(
      "Something broke here."
    )
    // No field is to blame, so none is marked.
    expect(start(region)).not.toHaveAttribute("aria-invalid")
    expect(end(region)).not.toHaveAttribute("aria-invalid")
    expect(days(region)).not.toHaveAttribute("aria-invalid")
    expect(within(region).queryByText("Working hours saved")).toBeNull()
  })

  it("keeps an edit made while saving, to be saved next", async () => {
    const user = userEvent.setup()
    const answer = gate()
    const { patched } = stubHours({ gate: answer.closed })
    const region = await renderHours()

    await setTime(user, end(region), "17:30")
    await user.click(saveButton(region))
    await waitFor(() => expect(patched).toHaveLength(1))
    await setTime(user, end(region), "17:45")
    answer.open()

    // The save is over: Save is open again, for the edit not yet saved.
    await waitFor(() =>
      expect(saveButton(region)).not.toHaveAttribute("aria-disabled", "true")
    )
    expect(end(region)).toHaveValue("17:45")
    // 17:30 was saved, but what the form shows was not: no "saved" (#379).
    expect(within(region).queryByText("Working hours saved")).toBeNull()

    await user.click(saveButton(region))
    await waitFor(() => expect(patched).toHaveLength(2))
    expect(patched[1]).toEqual({ work_day_end: "17:45" })
    expect(await within(region).findByText("Working hours saved")).toBeVisible()
  })

  it("leaves a refusal off a field changed while saving", async () => {
    const user = userEvent.setup()
    const answer = gate()
    const { patched } = stubHours({
      gate: answer.closed,
      patch: () =>
        json(422, {
          error: {
            code: "validation_error",
            message: "Request validation failed",
            details: [{ loc: ["body", "work_days"], msg: "Not these days" }],
          },
        }),
    })
    const region = await renderHours()

    await user.click(day(region, "Sunday"))
    await user.click(saveButton(region))
    await waitFor(() => expect(patched).toHaveLength(1))
    await user.click(day(region, "Saturday"))
    answer.open()

    // The refusal was of days the form no longer has (#379).
    await waitFor(() =>
      expect(saveButton(region)).not.toHaveAttribute("aria-disabled", "true")
    )
    expect(days(region)).not.toHaveAttribute("aria-invalid")
    expect(days(region)).toHaveAccessibleDescription(
      "Default: Monday to Friday."
    )
    // Still, nothing was saved: the form says so (#381 review).
    expect(within(region).getByRole("alert")).toHaveTextContent(
      "Request validation failed"
    )
  })

  it("leaves the order refusal off End when Start changed while saving", async () => {
    const user = userEvent.setup()
    const answer = gate()
    const { patched } = stubHours({
      gate: answer.closed,
      patch: () =>
        apiError(422, "validation_error", "work_day_end must be after start"),
    })
    const region = await renderHours()

    await setTime(user, end(region), "17:00")
    await user.click(saveButton(region))
    await waitFor(() => expect(patched).toHaveLength(1))
    await setTime(user, start(region), "08:00")
    answer.open()

    // The order refused is not the one the form has now.
    expect(await within(region).findByRole("alert")).toHaveTextContent(
      "work_day_end must be after start"
    )
    expect(end(region)).not.toHaveAttribute("aria-invalid")
  })

  it("marks a refusal without taking focus from a field in use", async () => {
    const user = userEvent.setup()
    const answer = gate()
    const { patched } = stubHours({
      gate: answer.closed,
      patch: () =>
        json(422, {
          error: {
            code: "validation_error",
            message: "Request validation failed",
            details: [
              { loc: ["body", "work_day_start"], msg: "Not this start" },
            ],
          },
        }),
    })
    const region = await renderHours()

    await setTime(user, start(region), "10:00")
    await user.click(saveButton(region))
    await waitFor(() => expect(patched).toHaveLength(1))
    await setTime(user, end(region), "17:00")
    answer.open()

    await waitFor(() =>
      expect(start(region)).toHaveAttribute("aria-invalid", "true")
    )
    // The user is typing in End: focus stays there (#381 review).
    expect(end(region)).toHaveFocus()
  })

  it("works without Telegram", async () => {
    const user = userEvent.setup()
    const { patched } = stubHours({
      telegram: { available: true, linked: false },
    })
    const region = await renderHours()

    await setTime(user, end(region), "17:00")
    await user.click(saveButton(region))

    await waitFor(() => expect(patched).toEqual([{ work_day_end: "17:00" }]))
  })

  it("marks a working day with a check, not by its shade alone", async () => {
    const user = userEvent.setup()
    stubHours()
    const region = await renderHours()

    // Every day keeps its check's room, so pressing one never moves the
    // others (#377 review): an off day's check is only hidden.
    const check = (name: string) =>
      day(region, name).querySelector("svg[aria-hidden='true']")
    for (const name of WEEK) expect(check(name)).not.toBeNull()
    expect(check("Monday")).not.toHaveClass("invisible")
    expect(check("Sunday")).toHaveClass("invisible")
    await user.click(day(region, "Sunday"))
    expect(check("Sunday")).not.toHaveClass("invisible")
    // The check is not read out: aria-pressed already says it.
    expect(day(region, "Sunday")).toHaveAccessibleName("Sunday")
  })

  it("days are buttons reached with the keyboard", async () => {
    const user = userEvent.setup()
    stubHours()
    const region = await renderHours()

    end(region).focus()
    await user.tab()
    expect(day(region, "Monday")).toHaveFocus()
    await user.keyboard(" ")
    expect(day(region, "Monday")).toHaveAttribute("aria-pressed", "false")
  })
})
