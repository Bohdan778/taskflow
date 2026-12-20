import { describe, expect, it } from "vitest"

import { defaultPanelFilters, panelTasks } from "@/features/canvas/panel"
import { task } from "@/test/tasks"

const docs = task({ id: 1, title: "Write API docs", project_id: 5 })
const auth = task({ id: 2, title: "API auth", status: "in_progress" })
const tokens = task({ id: 3, title: "Refresh tokens", status: "done" })
const domain = task({ id: 4, title: "Renew domain", project_id: 6 })
const all = [docs, auth, tokens, domain]

const ids = (list: { id: number }[]) => list.map((t) => t.id)

describe("panelTasks", () => {
  it("lists the open tasks not on the canvas by default", () => {
    expect(ids(panelTasks(all, new Set([4]), defaultPanelFilters))).toEqual([
      1, 2,
    ])
  })

  it("finds tasks by every word of the search, in any case", () => {
    const filters = { ...defaultPanelFilters, status: "all" as const }
    expect(
      ids(panelTasks(all, new Set(), { ...filters, query: "api" }))
    ).toEqual([1, 2])
    expect(
      ids(panelTasks(all, new Set(), { ...filters, query: " docs  WRITE " }))
    ).toEqual([1])
  })

  it("narrows by project and by status", () => {
    const filters = { ...defaultPanelFilters, status: "all" as const }
    expect(ids(panelTasks(all, new Set(), { ...filters, project: 5 }))).toEqual(
      [1]
    )
    expect(
      ids(panelTasks(all, new Set(), { ...filters, project: "none" }))
    ).toEqual([2, 3])
    expect(
      ids(panelTasks(all, new Set(), { ...filters, status: "done" }))
    ).toEqual([3])
  })
})
