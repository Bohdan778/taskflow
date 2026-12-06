import { expect, it } from "vitest"

it("runs in Pacific/Kiritimati, so local-time bugs show on any machine", () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
    "Pacific/Kiritimati"
  )
  // UTC+14: noon UTC on the 7th is already the 8th here.
  expect(new Date("2026-12-07T12:00:00Z").getDate()).toBe(8)
})
