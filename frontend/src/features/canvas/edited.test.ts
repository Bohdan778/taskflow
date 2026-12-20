import { describe, expect, it } from "vitest"

import { editedLabel, itemsLabel } from "@/features/canvas/edited"

const KYIV = "Europe/Kyiv"
// 20 Dec 2026, 14:00 in Kyiv (UTC+2).
const now = new Date("2026-12-20T12:00:00Z")

describe("editedLabel", () => {
  it.each([
    ["2026-12-20T11:59:30Z", "Edited just now"],
    ["2026-12-20T11:59:00Z", "Edited 1 minute ago"],
    ["2026-12-20T11:15:00Z", "Edited 45 minutes ago"],
    ["2026-12-20T11:00:00Z", "Edited 1 hour ago"],
    // 00:30 in Kyiv today, 22:30 UTC yesterday.
    ["2026-12-19T22:30:00Z", "Edited 13 hours ago"],
    // 23:30 in Kyiv yesterday.
    ["2026-12-19T21:30:00Z", "Edited yesterday"],
    ["2026-12-05T09:00:00Z", "Edited 5 Dec"],
    ["2025-12-05T09:00:00Z", "Edited 5 Dec 2025"],
    // A clock a little ahead of the server's still says "just now".
    ["2026-12-20T12:00:20Z", "Edited just now"],
  ])("%s reads %s", (at, label) => {
    expect(editedLabel(at, KYIV, now)).toBe(label)
  })
})

describe("itemsLabel", () => {
  it.each([
    [0, "0 items"],
    [1, "1 item"],
    [24, "24 items"],
  ])("%i reads %s", (count, label) => {
    expect(itemsLabel(count)).toBe(label)
  })
})
