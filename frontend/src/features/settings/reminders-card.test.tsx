import { act, screen, waitFor, within } from "@testing-library/react"
import { focusManager } from "@tanstack/react-query"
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

const savedSettings = {
  ...kyivSettings,
  remind_task_due: true,
  task_due_lead_minutes: 60,
  remind_event_start: true,
  event_start_lead_minutes: 15,
  morning_plan: true,
  evening_summary: false,
  remind_habits: true,
  habit_reminder_time: "20:00:00",
}

type Telegram = { available: boolean; linked: boolean }

/** The settings API over settings it keeps, as the server would. */
function stubReminders(
  telegram: Telegram = { available: true, linked: true },
  extra: Record<string, Handler> = {}
) {
  let saved = { ...savedSettings }
  const patched: Record<string, unknown>[] = []
  const fetchMock = stubApi({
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
      saved = { ...saved, ...body }
      return json(200, saved)
    },
    ...extra,
  })
  return { patched, fetchMock }
}

async function renderReminders() {
  renderApp("/settings", { token: "tok" })
  const region = await screen.findByRole("region", { name: "Reminders" })
  // The saved values are shown once the settings are in.
  await within(region).findByRole("switch", {
    name: "Before a task's deadline",
  })
  return region
}

const taskSwitch = (r: HTMLElement) =>
  within(r).getByRole("switch", { name: "Before a task's deadline" })
const eventSwitch = (r: HTMLElement) =>
  within(r).getByRole("switch", { name: "Before an event starts" })
const morningSwitch = (r: HTMLElement) =>
  within(r).getByRole("switch", { name: "Morning plan" })
const eveningSwitch = (r: HTMLElement) =>
  within(r).getByRole("switch", { name: "Evening summary" })
const taskMinutes = (r: HTMLElement) =>
  within(r).getByRole("spinbutton", { name: "Minutes before the deadline" })
const eventMinutes = (r: HTMLElement) =>
  within(r).getByRole("spinbutton", { name: "Minutes before the event" })
const habitSwitch = (r: HTMLElement) =>
  within(r).getByRole("switch", { name: "Habit reminder" })
const habitTime = (r: HTMLElement) =>
  within(r).getByLabelText("Time of the habit reminder")
const saveButton = (r: HTMLElement) =>
  within(r).getByRole("button", { name: "Save" })

describe("Reminders card", () => {
  it("shows the saved reminders, with nothing to save yet", async () => {
    stubReminders()
    const region = await renderReminders()

    expect(taskSwitch(region)).toBeChecked()
    expect(taskMinutes(region)).toHaveValue(60)
    expect(eventSwitch(region)).toBeChecked()
    expect(eventMinutes(region)).toHaveValue(15)
    expect(morningSwitch(region)).toBeChecked()
    expect(eveningSwitch(region)).not.toBeChecked()
    expect(saveButton(region)).toHaveAttribute("aria-disabled", "true")
    // The range is said before anything is typed wrong, and the default
    // always, so a changed value can be put back (#360).
    expect(taskMinutes(region)).toHaveAccessibleDescription(
      "1 to 1440 (a day). Default: 60 minutes."
    )
    expect(eventMinutes(region)).toHaveAccessibleDescription(
      "1 to 1440 (a day). Default: 15 minutes."
    )
    expect(habitTime(region)).toHaveAccessibleDescription(
      "In your time zone. Default: 20:00."
    )
  })

  it("points the plan and the summary to Working hours", async () => {
    stubReminders()
    const region = await renderReminders()

    // The hours and their defaults are in their own card (#367), not
    // repeated here twice.
    for (const control of [morningSwitch(region), eveningSwitch(region)]) {
      expect(control).toHaveAccessibleDescription(
        /Change them in Working hours\.$/
      )
      expect(control).not.toHaveAccessibleDescription(/Default working hours/)
    }
    const links = within(region).getAllByRole("link", { name: "Working hours" })
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link).toHaveAttribute("href", "#working-hours")
    }
    expect(
      within(region).getByText(/All reminders are on by default\./)
    ).toBeVisible()
  })

  it("saves only what changed", async () => {
    const user = userEvent.setup()
    const { patched } = stubReminders()
    const region = await renderReminders()

    await user.click(morningSwitch(region))
    await user.click(eveningSwitch(region))
    await user.clear(taskMinutes(region))
    await user.type(taskMinutes(region), "30")
    await user.click(saveButton(region))

    await waitFor(() => expect(patched).toHaveLength(1))
    expect(patched[0]).toEqual({
      task_due_lead_minutes: 30,
      morning_plan: false,
      evening_summary: true,
    })
    expect(
      await within(region).findByText("Reminders saved")
    ).toBeInTheDocument()
    expect(saveButton(region)).toHaveAttribute("aria-disabled", "true")
  })

  it("turns the minutes off with their reminder", async () => {
    const user = userEvent.setup()
    stubReminders()
    const region = await renderReminders()

    await user.click(eventSwitch(region))

    expect(eventSwitch(region)).not.toBeChecked()
    expect(eventMinutes(region)).toBeDisabled()
    expect(taskMinutes(region)).toBeEnabled()
  })

  it("keeps only the edits made while saving, not what was saved", async () => {
    const user = userEvent.setup()
    let release = () => {}
    let saved = { ...savedSettings }
    const patched: Record<string, unknown>[] = []
    stubReminders(undefined, {
      "PATCH /api/v1/users/me/settings": async (request) => {
        const body = (await request.json()) as Record<string, unknown>
        patched.push(body)
        await new Promise<void>((resolve) => (release = resolve))
        saved = { ...saved, ...body }
        return json(200, saved)
      },
      "GET /api/v1/users/me/settings": () => json(200, saved),
    })
    const region = await renderReminders()

    await user.click(morningSwitch(region))
    await user.click(saveButton(region))
    await waitFor(() => expect(patched).toHaveLength(1))
    // Changed while the first save is out.
    await user.click(eveningSwitch(region))
    release()
    await within(region).findByText("Reminders saved")

    // Saved elsewhere since (another tab), then read again when this window
    // gets the focus back: the plan shows what the server has now.
    saved = { ...saved, morning_plan: true }
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await waitFor(() => expect(morningSwitch(region)).toBeChecked())
    // The edit made while saving is still there, to be saved next.
    expect(eveningSwitch(region)).toBeChecked()
    focusManager.setFocused(undefined)
  })

  it("does not ask the rest of the app again after saving", async () => {
    // Unlike the time zone, reminders do not move the user's day.
    const user = userEvent.setup()
    const { patched, fetchMock } = stubReminders()
    const region = await renderReminders()
    const telegramAsked = () =>
      fetchMock.mock.calls.filter(
        ([request]) => new URL(request.url).pathname === "/api/v1/telegram"
      ).length
    await waitFor(() => expect(telegramAsked()).toBeGreaterThan(0))
    const before = telegramAsked()

    await user.click(eveningSwitch(region))
    await user.click(saveButton(region))
    await within(region).findByText("Reminders saved")

    expect(patched).toHaveLength(1)
    expect(telegramAsked()).toBe(before)
  })

  it("drops a minutes error once its reminder is off and saved", async () => {
    const user = userEvent.setup()
    const { patched } = stubReminders()
    const region = await renderReminders()
    await user.clear(taskMinutes(region))
    await user.click(saveButton(region))
    expect(taskMinutes(region)).toHaveAttribute("aria-invalid", "true")

    // Off, its minutes are not used: the bad value is not sent either.
    await user.click(taskSwitch(region))
    expect(taskMinutes(region)).not.toHaveAttribute("aria-invalid")
    await user.click(saveButton(region))

    await within(region).findByText("Reminders saved")
    expect(patched).toEqual([{ remind_task_due: false }])
    expect(taskMinutes(region)).toHaveValue(60)
    expect(taskMinutes(region)).not.toHaveAttribute("aria-invalid")
    await user.click(taskSwitch(region))
    expect(taskMinutes(region)).not.toHaveAttribute("aria-invalid")
  })

  it.each(["0", "1441", "2.5", ""])(
    "refuses %j minutes next to the field, without saving",
    async (minutes) => {
      const user = userEvent.setup()
      const { patched } = stubReminders()
      const region = await renderReminders()

      await user.clear(taskMinutes(region))
      if (minutes) await user.type(taskMinutes(region), minutes)
      await user.click(saveButton(region))

      const field = taskMinutes(region)
      expect(field).toHaveAttribute("aria-invalid", "true")
      expect(field).toHaveAccessibleDescription(
        "Enter a whole number of minutes from 1 to 1440. Default: 60 minutes."
      )
      expect(field).toHaveFocus()
      expect(patched).toEqual([])
    }
  )

  it("shows the server's error next to its field", async () => {
    const user = userEvent.setup()
    stubReminders(undefined, {
      "PATCH /api/v1/users/me/settings": () =>
        json(422, {
          error: {
            code: "validation_error",
            message: "Request validation failed",
            details: [
              {
                loc: ["body", "event_start_lead_minutes"],
                msg: "Input should be less than or equal to 1440",
                type: "less_than_equal",
              },
            ],
          },
        }),
    })
    const region = await renderReminders()

    await user.clear(eventMinutes(region))
    await user.type(eventMinutes(region), "20")
    await user.click(saveButton(region))

    await waitFor(() =>
      expect(eventMinutes(region)).toHaveAttribute("aria-invalid", "true")
    )
    expect(eventMinutes(region)).toHaveAccessibleDescription(
      "Input should be less than or equal to 1440 Default: 15 minutes."
    )
    expect(taskMinutes(region)).not.toHaveAttribute("aria-invalid")
  })

  it("says why saving failed when it is not about one field", async () => {
    const user = userEvent.setup()
    stubReminders(undefined, {
      "PATCH /api/v1/users/me/settings": () =>
        apiError(500, "internal_error", "Internal server error"),
    })
    const region = await renderReminders()

    await user.click(eveningSwitch(region))
    await user.click(saveButton(region))

    expect(await within(region).findByRole("alert")).toBeInTheDocument()
  })

  it("is on once Telegram is linked", async () => {
    stubReminders()
    const region = await renderReminders()

    await waitFor(() =>
      expect(taskSwitch(region)).not.toHaveAttribute("aria-disabled")
    )
    expect(taskMinutes(region)).toBeEnabled()
  })

  it.each([
    [{ available: true, linked: false }, "Connect Telegram above"],
    [{ available: false, linked: false }, "The Telegram bot is not set up"],
    [null, "Could not check your Telegram link"],
  ])("is off until Telegram is linked (%j)", async (telegram, explanation) => {
    stubReminders(
      telegram ?? undefined,
      telegram
        ? {}
        : {
            "GET /api/v1/telegram": () =>
              apiError(500, "internal_error", "Internal server error"),
          }
    )
    const region = await renderReminders()

    // The reason first: until the status is in, the form is off anyway.
    await within(region).findByText(new RegExp(explanation))
    const reason = new RegExp(explanation)
    // A switch is a <span role="switch">: off is aria-disabled.
    for (const control of [
      taskSwitch(region),
      eventSwitch(region),
      morningSwitch(region),
      eveningSwitch(region),
    ]) {
      expect(control).toHaveAttribute("aria-disabled", "true")
      expect(control).toHaveAccessibleDescription(reason)
    }
    for (const field of [taskMinutes(region), eventMinutes(region)]) {
      expect(field).toBeDisabled()
      expect(field).toHaveAccessibleDescription(reason)
    }
    expect(saveButton(region)).toHaveAttribute("aria-disabled", "true")
  })

  it("shows the habit reminder switch and time", async () => {
    stubReminders()
    const region = await renderReminders()

    expect(habitSwitch(region)).toBeChecked()
    expect(habitTime(region)).toHaveValue("20:00")
    expect(habitTime(region)).toHaveAttribute("type", "time")
  })

  it("saves a new habit reminder time", async () => {
    const user = userEvent.setup()
    const { patched } = stubReminders()
    const region = await renderReminders()

    await user.clear(habitTime(region))
    await user.type(habitTime(region), "07:30")
    await user.click(saveButton(region))

    await waitFor(() => expect(patched).toHaveLength(1))
    expect(patched[0]).toEqual({ habit_reminder_time: "07:30" })
  })

  it("turns the habit reminder off, with its time", async () => {
    const user = userEvent.setup()
    const { patched } = stubReminders()
    const region = await renderReminders()

    await user.click(habitSwitch(region))
    expect(habitTime(region)).toBeDisabled()
    await user.click(saveButton(region))

    await waitFor(() => expect(patched).toHaveLength(1))
    expect(patched[0]).toEqual({ remind_habits: false })
  })

  it("asks for a time when the habit reminder time is empty", async () => {
    const user = userEvent.setup()
    const { patched } = stubReminders()
    const region = await renderReminders()

    await user.clear(habitTime(region))
    await user.click(saveButton(region))

    expect(habitTime(region)).toHaveAttribute("aria-invalid", "true")
    expect(habitTime(region)).toHaveAccessibleDescription(
      "Enter a time, such as 20:00. Default: 20:00."
    )
    expect(patched).toHaveLength(0)
  })

  it("shows the server's error next to the habit reminder time", async () => {
    const user = userEvent.setup()
    stubReminders(undefined, {
      "PATCH /api/v1/users/me/settings": () =>
        json(422, {
          error: {
            code: "validation_error",
            message: "Request validation failed",
            details: [
              {
                loc: ["body", "habit_reminder_time"],
                msg: "Input should be in a valid time format",
                type: "time_parsing",
              },
            ],
          },
        }),
    })
    const region = await renderReminders()

    await user.clear(habitTime(region))
    await user.type(habitTime(region), "07:30")
    await user.click(saveButton(region))

    await waitFor(() =>
      expect(habitTime(region)).toHaveAttribute("aria-invalid", "true")
    )
    expect(habitTime(region)).toHaveAccessibleDescription(
      "Input should be in a valid time format Default: 20:00."
    )
  })

  it("keeps the habit reminder off until Telegram is linked", async () => {
    stubReminders({ available: true, linked: false })
    const region = await renderReminders()

    await within(region).findByText(/Connect Telegram above/)
    expect(habitSwitch(region)).toHaveAttribute("aria-disabled", "true")
    expect(habitTime(region)).toBeDisabled()
  })
})
