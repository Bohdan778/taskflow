/**
 * The settings a new account starts with (app/modules/users/models.py),
 * shown beside the fields so a changed one can be put back (#360).
 * tests/test_user_settings.py reads this file and checks it against the
 * settings the API gives a new user: keep one value per line, as here.
 */
export const SETTINGS_DEFAULTS = {
  task_due_lead_minutes: 60,
  event_start_lead_minutes: 15,
  habit_reminder_time: "20:00",
  work_day_start: "09:00",
  work_day_end: "18:00",
  work_days: [1, 2, 3, 4, 5],
} as const

/** ISO weekdays, as work_days counts them: 1 is Monday. */
export const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]

/** The default working days in words, "Monday to Friday": they run in a row. */
export const DEFAULT_WORK_DAYS_TEXT = `${WEEKDAYS[SETTINGS_DEFAULTS.work_days[0] - 1]} to ${
  WEEKDAYS[SETTINGS_DEFAULTS.work_days.at(-1)! - 1]
}`
