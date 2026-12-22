import type { QueryClient } from "@tanstack/react-query"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import {
  allowSlowCalendarRenders,
  calendarEvent,
  renderCalendar,
  stubCalendar,
  warmUpCalendar,
  type TestEvent,
} from "@/test/calendar"
import { apiError, json, type Handler } from "@/test/render-app"

allowSlowCalendarRenders()
warmUpCalendar()

// Monday 7 Dec, 09:00-09:30 in Kyiv (UTC+2).
const standup = () =>
  calendarEvent({
    id: 1,
    title: "Standup",
    start_time: "2026-12-07T07:00:00Z",
    end_time: "2026-12-07T07:30:00Z",
  })

const tasks = [
  { id: 5, title: "Write report" },
  { id: 6, title: "Fix bug" },
]

/** A server that stores events: POST, PATCH and DELETE change `events`. */
function stubServer(events: TestEvent[], extra: Record<string, Handler> = {}) {
  const sent: { method: string; path: string; body: unknown }[] = []
  async function record(request: Request) {
    const body = request.method === "DELETE" ? null : await request.json()
    sent.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body,
    })
    return body as Partial<TestEvent>
  }
  const stub = stubCalendar(events, {
    "GET /api/v1/tasks": () => json(200, tasks),
    "POST /api/v1/schedule": async (request) => {
      const body = await record(request)
      const event = { ...calendarEvent(), ...body, id: 100 } as TestEvent
      events.push(event)
      return json(201, event)
    },
    "PATCH /api/v1/schedule/1": async (request) => {
      const body = await record(request)
      Object.assign(events[0], body)
      return json(200, events[0])
    },
    "DELETE /api/v1/schedule/1": async (request) => {
      await record(request)
      events.splice(0, 1)
      return new Response(null, { status: 204 })
    },
    ...extra,
  })
  return { ...stub, sent }
}

function dialog() {
  return screen.findByRole("dialog")
}

/**
 * Waits until the conflict check for [start, end) has its answer on screen:
 * "no warning" means something only after that (before it, the check shows
 * nothing either).
 */
async function conflictCheckDone(
  queryClient: QueryClient,
  start: string,
  end: string
) {
  await waitFor(() =>
    expect(queryClient.getQueryState(["schedule", start, end])?.status).toBe(
      "success"
    )
  )
  // Let the dialog re-render with the answer.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

function setTime(label: "Start" | "End", value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function openAt(hourCell: string) {
  await userEvent.click(await screen.findByRole("button", { name: hourCell }))
  return dialog()
}

async function openEvent(name: string) {
  await userEvent.click(await screen.findByRole("button", { name }))
  return dialog()
}

describe("EventDialog", () => {
  it("creates an event at the clicked hour, in the user's timezone", async () => {
    const events: TestEvent[] = []
    const { sent } = stubServer(events)
    renderCalendar()
    const user = userEvent.setup()

    const form = await openAt("New event at 10:00, Mon 7 Dec")
    expect(within(form).getByText("New event")).toBeInTheDocument()
    expect(screen.getByLabelText("Start")).toHaveValue("2026-12-07T10:00")
    expect(screen.getByLabelText("End")).toHaveValue("2026-12-07T11:00")
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveFocus())

    await user.type(screen.getByLabelText("Title"), "  Review ")
    await user.click(within(form).getByRole("button", { name: "Save" }))

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/api/v1/schedule",
        body: {
          title: "Review",
          description: null,
          start_time: "2026-12-07T08:00:00.000Z",
          end_time: "2026-12-07T09:00:00.000Z",
          task_id: null,
        },
      },
    ])
    const monday = screen.getByRole("group", { name: "Mon 7 Dec" })
    expect(
      await within(monday).findByRole("button", {
        name: "Review, 10:00 – 11:00",
      })
    ).toBeInTheDocument()
  })

  describe("description limit (#253)", () => {
    async function saveWithDescription(text: string) {
      const user = userEvent.setup()
      const form = await openAt("New event at 10:00, Mon 7 Dec")
      await user.type(screen.getByLabelText("Title"), "Review")
      await user.click(screen.getByLabelText("Description"))
      await user.paste(text)
      await user.click(within(form).getByRole("button", { name: "Save" }))
      return form
    }

    it("refuses a description over 5000 characters", async () => {
      const { sent } = stubServer([])
      renderCalendar()

      await saveWithDescription("d".repeat(5001))

      const description = screen.getByLabelText("Description")
      expect(description).toHaveAttribute("aria-invalid", "true")
      expect(description).toHaveAccessibleDescription(
        "Keep the description to 5000 characters."
      )
      expect(description).toHaveFocus()
      expect(sent).toEqual([])
    })

    it("saves a description of exactly 5000 characters", async () => {
      const { sent } = stubServer([])
      renderCalendar()

      await saveWithDescription("d".repeat(5000))

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      expect(sent).toEqual([
        expect.objectContaining({
          body: expect.objectContaining({ description: "d".repeat(5000) }),
        }),
      ])
    })
  })

  it("checks the fields before sending anything", async () => {
    const { sent } = stubServer([])
    renderCalendar()
    const user = userEvent.setup()

    const form = await openAt("New event at 10:00, Mon 7 Dec")
    setTime("End", "2026-12-07T10:00")
    await user.click(within(form).getByRole("button", { name: "Save" }))

    expect(within(form).getByText("Enter a title.")).toBeInTheDocument()
    expect(
      within(form).getByText("End must be after the start.")
    ).toBeInTheDocument()
    expect(screen.getByLabelText("Title")).toHaveAttribute(
      "aria-invalid",
      "true"
    )
    expect(screen.getByLabelText("Title")).toHaveFocus()
    expect(sent).toEqual([])
  })

  it("warns about an overlapping event before saving and marks it in the grid", async () => {
    stubServer([standup()])
    const { queryClient } = renderCalendar()

    const form = await openAt("New event at 09:00, Mon 7 Dec")

    const warning = await within(form).findByRole("alert")
    expect(warning).toHaveTextContent("Overlaps with")
    expect(warning).toHaveTextContent("Standup, 09:00 – 09:30")
    // The modal dialog makes the page behind it inert, hence hidden: true.
    const chip = () =>
      screen.getByRole("button", {
        name: "Standup, 09:00 – 09:30",
        hidden: true,
      })
    expect(chip()).toHaveAttribute("data-conflict", "true")
    // The warning icon leaves a narrow chip to its title (colour, border and
    // the note still say it); jsdom does not lay out, so the class is the handle.
    expect(chip().querySelector("svg.text-destructive")).toHaveClass(
      "hidden",
      "@[5rem]:block"
    )

    // Touching is not overlapping: 09:30 (07:30Z) to 10:00 is free.
    setTime("Start", "2026-12-07T09:30")
    await conflictCheckDone(
      queryClient,
      "2026-12-07T07:30:00.000Z",
      "2026-12-07T08:00:00.000Z"
    )
    expect(within(form).queryByRole("alert")).toBeNull()
    expect(chip()).not.toHaveAttribute("data-conflict")
  })

  it("does not report the event being edited as its own conflict", async () => {
    stubServer([standup()])
    const { queryClient } = renderCalendar()

    const form = await openEvent("Standup, 09:00 – 09:30")
    expect(within(form).getByText("Edit event")).toBeInTheDocument()
    expect(screen.getByLabelText("Title")).toHaveValue("Standup")

    // The server answers the check for the event's own time with the event.
    await conflictCheckDone(
      queryClient,
      "2026-12-07T07:00:00.000Z",
      "2026-12-07T07:30:00.000Z"
    )
    expect(within(form).queryByRole("alert")).toBeNull()
  })

  it("shows the conflicts from a 409 and keeps what was typed", async () => {
    const hidden = calendarEvent({
      id: 7,
      title: "Hidden call",
      start_time: "2026-12-07T08:00:00Z",
      end_time: "2026-12-07T08:30:00Z",
    })
    stubServer([], {
      "POST /api/v1/schedule": () =>
        json(409, {
          error: {
            code: "conflict",
            message: "This time overlaps with another event",
            details: [hidden],
          },
        }),
    })
    renderCalendar()
    const user = userEvent.setup()

    const form = await openAt("New event at 10:00, Mon 7 Dec")
    await user.type(screen.getByLabelText("Title"), "Review")
    await user.click(within(form).getByRole("button", { name: "Save" }))

    const alert = await within(form).findByRole("alert")
    expect(alert).toHaveTextContent("Could not save: this time overlaps with")
    expect(alert).toHaveTextContent("Hidden call, 10:00 – 10:30")
    expect(screen.getByLabelText("Title")).toHaveValue("Review")
    expect(screen.getByRole("dialog")).toBeInTheDocument()
  })

  it("says so when the user is at their cap of events", async () => {
    const message =
      "You can have at most 10000 events in your schedule: delete some to add more"
    stubServer([], {
      "POST /api/v1/schedule": () => apiError(409, "events_limit", message),
    })
    renderCalendar()
    const user = userEvent.setup()

    const form = await openAt("New event at 10:00, Mon 7 Dec")
    await user.type(screen.getByLabelText("Title"), "Review")
    await user.click(within(form).getByRole("button", { name: "Save" }))

    expect(await within(form).findByText(message)).toBeInTheDocument()
    expect(within(form).queryByText(/overlaps/)).toBeNull()
    expect(screen.getByLabelText("Title")).toHaveValue("Review")
  })

  it("shows a form error when saving fails for another reason", async () => {
    stubServer([], {
      "POST /api/v1/schedule": () => apiError(500, "internal", "boom"),
    })
    renderCalendar()
    const user = userEvent.setup()

    const form = await openAt("New event at 10:00, Mon 7 Dec")
    await user.type(screen.getByLabelText("Title"), "Review")
    await user.click(within(form).getByRole("button", { name: "Save" }))

    expect(
      await within(form).findByText("Something went wrong. Try again.")
    ).toBeInTheDocument()
    expect(screen.getByLabelText("Title")).toHaveValue("Review")
  })

  it("sends only the changed fields on edit", async () => {
    const events = [standup()]
    const { sent } = stubServer(events)
    renderCalendar()
    const user = userEvent.setup()

    const form = await openEvent("Standup, 09:00 – 09:30")
    await user.clear(screen.getByLabelText("Title"))
    await user.type(screen.getByLabelText("Title"), "Daily standup")
    await user.click(within(form).getByRole("button", { name: "Save" }))

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(sent).toEqual([
      {
        method: "PATCH",
        path: "/api/v1/schedule/1",
        body: { title: "Daily standup" },
      },
    ])
    expect(
      await screen.findByRole("button", {
        name: "Daily standup, 09:00 – 09:30",
      })
    ).toBeInTheDocument()
  })

  it("does not move an event in a repeated DST hour when only the title changes", async () => {
    // Kyiv falls back at 04:00 on 2027-10-31: 03:00-04:00 happens twice.
    // 01:30Z is the second 03:30, which the form shows as just "03:30".
    const events = [
      calendarEvent({
        id: 1,
        title: "Night job",
        start_time: "2027-10-31T01:30:00Z",
        end_time: "2027-10-31T02:00:00Z",
      }),
    ]
    const { sent } = stubServer(events)
    renderCalendar("?view=day&date=2027-10-31")
    const user = userEvent.setup()

    const form = await openEvent("Night job, 03:30 – 04:00")
    await user.type(screen.getByLabelText("Title"), "!")
    await user.click(within(form).getByRole("button", { name: "Save" }))

    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({
      method: "PATCH",
      path: "/api/v1/schedule/1",
      body: { title: "Night job!" },
    })
  })

  it("deletes an event after a confirmation", async () => {
    const { sent } = stubServer([standup()])
    renderCalendar()
    const user = userEvent.setup()

    const form = await openEvent("Standup, 09:00 – 09:30")
    await user.click(within(form).getByRole("button", { name: "Delete" }))
    const confirm = await screen.findByRole("alertdialog")
    expect(confirm).toHaveTextContent("Delete “Standup”?")
    await user.click(
      within(confirm).getByRole("button", { name: "Delete event" })
    )

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(sent).toEqual([
      { method: "DELETE", path: "/api/v1/schedule/1", body: null },
    ])
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Standup,/ })).toBeNull()
    )
  })

  it("links an event to a task and unlinks it", async () => {
    const events = [{ ...standup(), task_id: 6 }]
    const { sent } = stubServer(events)
    renderCalendar()
    const user = userEvent.setup()

    let form = await openAt("New event at 10:00, Mon 7 Dec")
    await user.type(screen.getByLabelText("Title"), "Report")
    await within(form).findByRole("option", { name: "Write report" })
    await user.selectOptions(screen.getByLabelText("Task"), "Write report")
    await user.click(within(form).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].body).toMatchObject({ task_id: 5 })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    form = await openEvent("Standup, 09:00 – 09:30")
    const link = await within(form).findByRole("link", { name: "Fix bug" })
    expect(link).toHaveAttribute("href", "/tasks/6")
    await user.selectOptions(screen.getByLabelText("Task"), "No task")
    await user.click(within(form).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toEqual({
      method: "PATCH",
      path: "/api/v1/schedule/1",
      body: { task_id: null },
    })
  })

  it("closes on Escape without saving", async () => {
    const { sent } = stubServer([])
    renderCalendar()
    const user = userEvent.setup()

    await openAt("New event at 10:00, Mon 7 Dec")
    await user.keyboard("{Escape}")

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(sent).toEqual([])
  })
})
