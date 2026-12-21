import { describe, expect, it } from "vitest"

import {
  quickPlace,
  quickPlaceAfter,
  quickRect,
  quickTitle,
  TITLE_MAX,
} from "@/features/canvas/quick-create"
import type { Item, Section } from "@/features/canvas/sync"
import { project } from "@/test/tasks"

const backend = project({ id: 4, name: "Backend" })
const old = project({ id: 5, name: "Old", status: "archived" })
const projectById = new Map([
  [4, backend],
  [5, old],
])

function section(clientId: string, over: Partial<Section> = {}): Section {
  return {
    kind: "section",
    clientId,
    id: null,
    parent: null,
    x: 0,
    y: 0,
    width: 800,
    height: 400,
    z: 0,
    projectId: null,
    data: { name: clientId, collapsed: false },
    ...over,
  }
}

describe("quickRect", () => {
  it("centres a card of the usual size on the point, in whole pixels", () => {
    expect(quickRect({ x: 300.4, y: 200.6 })).toEqual({
      x: 180,
      y: 145,
      width: 240,
      height: 112,
    })
  })
})

describe("quickPlace", () => {
  const plain = section("plain")
  const backendSection = section("backend", { x: 1000, projectId: 4 })
  const inner = section("inner", {
    x: 1100,
    y: 100,
    width: 400,
    height: 200,
    parent: "backend",
  })
  const archived = section("old", { x: 3000, projectId: 5, closed: true })
  const items: Item[] = [plain, backendSection, inner, archived]

  it("puts the card on the open canvas without a project", () => {
    expect(quickPlace(items, { x: 2500, y: 100 }, projectById)).toEqual({
      rect: { x: 2380, y: 44, width: 240, height: 112 },
      parent: null,
      project: null,
    })
  })

  it("puts it in a plain section, still without a project", () => {
    const place = quickPlace(items, { x: 300, y: 200 }, projectById)
    expect(place.parent).toBe("plain")
    expect(place.project).toBeNull()
  })

  it("makes the task in the project of the project section under the point", () => {
    const place = quickPlace(items, { x: 1700, y: 300 }, projectById)
    expect(place.parent).toBe("backend")
    expect(place.project).toBe(backend)
  })

  it("takes the innermost section: a plain one in a project section gives no project", () => {
    const place = quickPlace(items, { x: 1300, y: 200 }, projectById)
    expect(place.parent).toBe("inner")
    expect(place.project).toBeNull()
  })

  it("does not put the card in an archived project's section, nor the task in that project", () => {
    expect(quickPlace(items, { x: 3200, y: 200 }, projectById)).toMatchObject({
      parent: null,
      project: null,
    })
  })

  it("gives no project when the section's project is deleted (not in the list)", () => {
    const gone = section("gone", { projectId: 99 })
    expect(quickPlace([gone], { x: 200, y: 200 }, projectById)).toMatchObject({
      parent: "gone",
      project: null,
    })
  })

  it("passes over a collapsed section", () => {
    const folded = section("folded", {
      data: { name: "folded", collapsed: true },
    })
    expect(
      quickPlace([folded], { x: 200, y: 200 }, projectById).parent
    ).toBeNull()
  })
})

describe("quickPlaceAfter", () => {
  const backendSection = section("backend", { projectId: 4 })
  const mobile = project({ id: 7, name: "Mobile" })
  const withMobile = new Map([...projectById, [7, mobile]])
  const mobileSection = section("mobile", { projectId: 7 })
  const plain = section("plain")

  it("keeps the section when it still gives the chosen project", () => {
    expect(
      quickPlaceAfter(
        [backendSection],
        { x: 200, y: 200 },
        projectById,
        backend
      ).parent
    ).toBe("backend")
  })

  it("keeps a plain section, or none, for a task made without a project", () => {
    expect(
      quickPlaceAfter([plain], { x: 200, y: 200 }, projectById, null).parent
    ).toBe("plain")
    expect(
      quickPlaceAfter([], { x: 200, y: 200 }, projectById, null).parent
    ).toBeNull()
  })

  it("puts the card in no section when the project section moved away", () => {
    expect(
      quickPlaceAfter([plain], { x: 200, y: 200 }, projectById, backend)
    ).toEqual({ rect: quickRect({ x: 200, y: 200 }), parent: null })
  })

  it("puts the card in no section when another project's section is now there", () => {
    expect(
      quickPlaceAfter([mobileSection], { x: 200, y: 200 }, withMobile, backend)
        .parent
    ).toBeNull()
    expect(
      quickPlaceAfter([mobileSection], { x: 200, y: 200 }, withMobile, null)
        .parent
    ).toBeNull()
  })
})

describe("quickTitle", () => {
  it("trims the text", () => {
    expect(quickTitle("  Ship it \n")).toBe("Ship it")
  })

  it("is null for an empty or blank text", () => {
    expect(quickTitle("")).toBeNull()
    expect(quickTitle("   ")).toBeNull()
  })

  it("cuts a title longer than the server takes", () => {
    expect(quickTitle("a".repeat(TITLE_MAX + 5))).toHaveLength(TITLE_MAX)
  })
})
