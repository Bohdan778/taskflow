# Working hours card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Working hours card in Settings that edits `work_day_start`, `work_day_end` and `work_days`, and the Reminders card pointing to it instead of repeating the default hours.

**Architecture:** Frontend only. A new `WorkingHoursCard` follows the pattern of `TimezoneCard` and `RemindersCard`: `useSettings()` for the saved values, a local draft, and `useUpdateSettings()` to PATCH only what changed. Order and emptiness are checked in the browser with the server's rule, so the usual mistakes get an error by the field before anything is sent. A 422 that the server still returns is shown by the field it names (`bodyFieldError`), and the order error (no field in its details) by End.

**Tech Stack:** React 19, TypeScript, shadcn/ui on Base UI (`Field`, `Input`, `ToggleGroup`), TanStack Query, Vitest + Testing Library.

**Spec:** [#367](https://github.com/Bohdan778/taskflow/issues/367), with its comment from the #368 review.

## Global Constraints

- The card is called **Working hours** and sits next to Reminders in `settings-page.tsx`, right before it.
- Start and end are `type="time"` in the time zone from Settings. Days are seven toggles, Monday to Sunday.
- Next to each field is its default, from `SETTINGS_DEFAULTS` in `frontend/src/features/settings/defaults.ts`: `Default: 09:00.`, `Default: 18:00.`, `Default: Monday to Friday.`
- The order rule matches `ends_after_start` in `app/modules/users/service.py`: the end is later than the start, or `00:00` (end of the day). Overnight hours such as 22:00–06:00 are not accepted.
- In the Reminders card, the Morning plan and Evening summary descriptions no longer say `Default working hours: …`. Instead they link to the Working hours card (comment on #367).
- Fields are reachable from the keyboard. Hints, defaults and errors are linked to their field through `aria-describedby`.
- The card works whether or not Telegram is linked: the calendar and free time slots read the working hours too.
- Copy is in English, as on the rest of the Settings page.

## Review Focus

1. **End at 00:00** (for example 16:00–00:00) is valid and saves without an error. *Task 1:* `accepts a day that ends at midnight`.
2. **All days off:** no PATCH is sent, and `Choose at least one working day.` appears by the days. *Task 1:* `asks for at least one working day`.
3. **A time field cleared:** no PATCH is sent, the error is by that field, and focus moves to it. *Task 1:* `asks for a time when one is cleared`.
4. **Telegram not linked:** the card stays editable and saves. *Task 1:* `works without Telegram`.
5. **Times come from the server as `09:00:00`:** an untouched card has nothing to save, and an unchanged time is not sent. *Task 1:* `shows the saved hours, with nothing to save yet`.

---

### Task 1: Working hours card

**Files:**
- Create: `frontend/src/features/settings/working-hours-card.tsx`
- Create: `frontend/src/features/settings/working-hours-card.test.tsx`
- Modify: `frontend/src/features/settings/defaults.ts` (export `WEEKDAYS`)
- Modify: `frontend/src/features/settings/settings-page.tsx` (render the card before `<RemindersCard />`; mention it in the docstring)

**Interfaces:**
- Consumes: `useSettings()` from `@/features/calendar/api`, `useUpdateSettings()` from `@/features/settings/settings-api`, `bodyFieldError`, `describeError` and `ApiError` from `@/lib/api/errors`, and `SETTINGS_DEFAULTS` and `DEFAULT_WORK_DAYS_TEXT` from `defaults.ts`.
- Produces:
  - `export function WorkingHoursCard(): JSX.Element`. Its `Card` has `id="working-hours"` (Task 2 links to it), `role="region"` and the heading "Working hours".
  - `export const WEEKDAYS` in `defaults.ts`, unchanged in content.

**What the card holds:**
- **Start** and **End:** `<Input type="time" step={60}>`, labelled `Start of the working day` and `End of the working day`. Each is described by the hint `In your time zone.` (or the error in its place) and then its default, as `TimeField` in `reminders-card.tsx` does.
- **Working days:** a `ToggleGroup` with `multiple`. Its value is the ISO days as strings. It has seven `ToggleGroupItem`s that show `Mon`…`Sun`, and each has an `aria-label` with the full weekday from `WEEKDAYS`. The group has `aria-labelledby` pointing at a `Working days` label and `aria-describedby` pointing at the error or the default.
- **Save** button and a `role="status"` line saying `Working hours saved`, as in `TimezoneForm`.
- **On Save,** the card sends only the fields that differ from the saved values: times as `HH:MM`, days as a sorted number array. Messages for the client-side checks:
  - an empty time: `Enter a time, such as 09:00.`;
  - wrong order: `The working day must end after it starts, or at 00:00 (midnight).` on End;
  - no days: `Choose at least one working day.`

  Focus moves to the first field with an error.
- **Server 422:**
  - with a field in its details (`bodyFieldError(error, "work_day_start" | "work_day_end" | "work_days")`), the message goes by that field;
  - a 422 with `details` null when times were sent (the order error) goes by End, using `describeError`;
  - anything else goes in an `Alert` under the fields.

- [ ] **Step 1: Write the failing tests** in `working-hours-card.test.tsx`. Use the `stubApi` and `renderApp("/settings", { token: "tok" })` pattern from `reminders-card.test.tsx`. The settings have `work_day_start: "09:00:00"`, `work_day_end: "18:00:00"` and `work_days: [1,2,3,4,5]`.
  - `shows the saved hours, with nothing to save yet`:
    - Start has the value `"09:00"` and End `"18:00"`;
    - Monday–Friday toggles are `aria-pressed="true"`, Saturday and Sunday `"false"`;
    - Save has `aria-disabled="true"`;
    - Start's accessible description is `"In your time zone. Default: 09:00."`, End's is `"In your time zone. Default: 18:00."`, and the group's is `"Default: Monday to Friday."`
  - `saves only what changed`: set End to `17:30`, press Saturday, then Save. The PATCH body is `{ work_day_end: "17:30", work_days: [1,2,3,4,5,6] }`, and `Working hours saved` appears.
  - `accepts a day that ends at midnight`: set Start `16:00` and End `00:00`, then Save. The PATCH body is `{ work_day_start: "16:00", work_day_end: "00:00" }` and there is no error.
  - `refuses an end before the start`: set End `08:00`, then Save. No PATCH is sent. End has `aria-invalid="true"` and the accessible description `"The working day must end after it starts, or at 00:00 (midnight). Default: 18:00."`, and it has focus.
  - `asks for a time when one is cleared`: clear Start, then Save. No PATCH is sent. Start has `aria-invalid="true"`, has focus and shows `Enter a time, such as 09:00.`
  - `asks for at least one working day`: un-press all five days, then Save. No PATCH is sent. The group is described by `"Choose at least one working day."`
  - `shows the server's refusal by the field`: the PATCH returns `apiError(422, "validation_error", "Request validation failed", [{ loc: ["body","work_days"], msg: "List should have at least 1 item" }])` after a change to days. The message is the group's description.
  - `shows the server's order refusal by End`: the PATCH returns 422 with the message `work_day_end must be after work_day_start, or 00:00 for the end of the day` and `details` null. That text is End's description.
  - `works without Telegram`: `GET /api/v1/telegram` returns `{ available: true, linked: false }`. Change End and save; the PATCH is sent.
  - `days are buttons reached with the keyboard`: Tab to the Monday toggle, press Space. It becomes `aria-pressed="false"`.

- [ ] **Step 2: Run them to see them fail.** Run `npm --prefix frontend run test -- working-hours-card`. Expected: FAIL, because the region "Working hours" is not found.

- [ ] **Step 3: Implement `WorkingHoursCard`** in `working-hours-card.tsx`, export `WEEKDAYS`, and render the card in `settings-page.tsx`. Write the order check as `endsAfterStart(start: string, end: string): boolean` (`end === "00:00" || end > start` on `HH:MM` strings). For the times shown, use `saved.slice(0, 5)`.

- [ ] **Step 4: Run the tests.** Run `npm --prefix frontend run test -- working-hours-card settings`. Expected: PASS.

- [ ] **Step 5: Commit**: `Settings: a Working hours card edits the start, the end and the days of the working day (#367)`

### Task 2: Reminders point to Working hours

**Files:**
- Modify: `frontend/src/features/settings/reminders-card.tsx:53-54,318-334`
- Modify: `frontend/src/features/settings/reminders-card.test.tsx:111-122`

**Interfaces:**
- Consumes: the `id="working-hours"` of Task 1's card.
- Produces: nothing.

- [ ] **Step 1: Change the test** `says the default working hours with the plan and the summary`. Rename it to `points the plan and the summary to Working hours`.
  - Both switches' accessible descriptions end with `Change them in Working hours.`, and neither contains `Default working hours`.
  - `within(region).getAllByRole("link", { name: "Working hours" })` gives two links with `href="#working-hours"`.

- [ ] **Step 2: Run it to see it fail.** Run `npm --prefix frontend run test -- reminders-card`. Expected: FAIL, because the descriptions still say the default hours.

- [ ] **Step 3: Implement.**
  - `ReminderSwitch.description` becomes `React.ReactNode`.
  - The plan and summary descriptions end with `Change them in <a href="#working-hours">Working hours</a>.`, styled as the page's other inline links (`underline underline-offset-4`).
  - Remove `WORKING_HOURS` and the `DEFAULT_WORK_DAYS_TEXT` import from this file.

- [ ] **Step 4: Run the tests.** Run `npm --prefix frontend run test -- settings`. Expected: PASS.

- [ ] **Step 5: Commit**: `Settings: the plan and the summary point to Working hours instead of the default hours (#367)`

### Task 3: Check in the browser and the whole suite

- [ ] **Step 1: Run the CI checks.** Run `npm --prefix frontend run lint`, `npm --prefix frontend run typecheck`, `npm --prefix frontend run format:check`, `npm --prefix frontend run test` and `pytest tests/test_user_settings.py`. The last one checks that `defaults.ts` matches the API. Expected: all pass.
- [ ] **Step 2: Check it in the browser with `playwright-cli`.** Do this against a local API on the test database: never Neon, and no bot or worker. Check:
  - the card in the light and the dark theme, at 375 px and on desktop;
  - Tab order Start → End → days → Save;
  - a save that shows `Working hours saved`;
  - the links in Reminders scrolling to the card;
  - no errors in the console.

  Take screenshots, then `playwright-cli close`.
