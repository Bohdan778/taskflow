import { describe, expect, it } from "vitest"

import {
  asShown,
  gridIn,
  isClosed,
  openTasksOf,
  otherProjectSection,
  projectMoves,
  sectionProject,
} from "@/features/canvas/project-sections"
import type { Card, Item, Section } from "@/features/canvas/sync"
import { project, task } from "@/test/tasks"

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
    width: 600,
    height: 400,
    z: 0,
    data: { name: clientId, collapsed: false },
    projectId: null,
    ...over,
  }
}

function card(
  clientId: string,
  taskId: number,
  over: Partial<Card> = {}
): Card {
  return {
    kind: "task",
    clientId,
    id: null,
    taskId,
    parent: null,
    x: 0,
    y: 0,
    width: 240,
    height: 112,
    z: 1,
    ...over,
  }
}

const proj = section("proj", { projectId: 4 })
const archived = section("archived", { projectId: 5, x: 1000 })
const deleted = section("deleted", { projectId: 99, x: 2000 })
const plain = section("plain", { x: 3000 })

describe("sectionProject", () => {
  it("is the project of a project section, null for others", () => {
    expect(sectionProject(proj, projectById)).toBe(backend)
    expect(sectionProject(plain, projectById)).toBeNull()
    expect(sectionProject(deleted, projectById)).toBeNull()
    expect(sectionProject(card("c", 1), projectById)).toBeNull()
  })

  it("closes an archived project's section only", () => {
    expect(isClosed(archived, projectById)).toBe(true)
    expect(isClosed(proj, projectById)).toBe(false)
    expect(isClosed(deleted, projectById)).toBe(false)
  })
})

describe("projectMoves", () => {
  const tasks = new Map([
    [1, task({ id: 1, title: "No project", project_id: null })],
    [2, task({ id: 2, title: "Elsewhere", project_id: 7 })],
    [3, task({ id: 3, title: "Already", project_id: 4 })],
  ])
  const items: Item[] = [
    proj,
    archived,
    deleted,
    plain,
    card("a", 1),
    card("b", 2),
    card("c", 3),
    card("inside", 2, { parent: "proj" }),
  ]
  const byId = new Map(items.map((i) => [i.clientId, i]))

  it("moves the task of a card dropped in an active project's section", () => {
    expect(
      projectMoves(
        [
          { clientId: "a", section: "proj" },
          { clientId: "b", section: "proj" },
          { clientId: "c", section: "proj" },
        ],
        byId,
        tasks,
        projectById
      )
    ).toEqual([
      {
        clientId: "a",
        taskId: 1,
        title: "No project",
        from: null,
        to: backend,
        section: "proj",
      },
      {
        clientId: "b",
        taskId: 2,
        title: "Elsewhere",
        from: 7,
        to: backend,
        section: "proj",
      },
    ])
  })

  it("never changes a task for a card taken out of or moved in a project section", () => {
    expect(
      projectMoves(
        [{ clientId: "inside", section: null }],
        byId,
        tasks,
        projectById
      )
    ).toEqual([])
    expect(
      projectMoves(
        [{ clientId: "inside", section: "proj" }],
        byId,
        tasks,
        projectById
      )
    ).toEqual([])
    expect(
      projectMoves(
        [{ clientId: "inside", section: "plain" }],
        byId,
        tasks,
        projectById
      )
    ).toEqual([])
  })

  it("does nothing for an archived or deleted project's section", () => {
    expect(
      projectMoves(
        [
          { clientId: "a", section: "archived" },
          { clientId: "b", section: "deleted" },
        ],
        byId,
        tasks,
        projectById
      )
    ).toEqual([])
  })
})

describe("otherProjectSection", () => {
  const byId = new Map<string, Item>([
    ["proj", proj],
    ["plain", plain],
  ])

  it("is the section's project when the task is in another project", () => {
    const c = card("c", 1, { parent: "proj" })
    expect(
      otherProjectSection(c, byId, task({ project_id: 7 }), projectById)
    ).toBe(backend)
    expect(
      otherProjectSection(c, byId, task({ project_id: null }), projectById)
    ).toBe(backend)
    expect(
      otherProjectSection(c, byId, task({ project_id: 4 }), projectById)
    ).toBeUndefined()
    expect(
      otherProjectSection(
        card("d", 1, { parent: "plain" }),
        byId,
        task({ project_id: 7 }),
        projectById
      )
    ).toBeUndefined()
  })
})

describe("openTasksOf", () => {
  it("lists the project's open tasks not on the canvas", () => {
    const tasks = [
      task({ id: 1, project_id: 4, status: "todo" }),
      task({ id: 2, project_id: 4, status: "in_progress" }),
      task({ id: 3, project_id: 4, status: "done" }),
      task({ id: 4, project_id: 7, status: "todo" }),
      task({ id: 5, project_id: 4, status: "todo" }),
    ]
    expect(openTasksOf(tasks, 4, new Set([5])).map((t) => t.id)).toEqual([1, 2])
  })
})

describe("gridIn", () => {
  it("lays cards in rows inside the section and grows it when needed", () => {
    const s = section("s", { width: 600, height: 200 })
    const { places, grow } = gridIn([s], s, 3)
    expect(places).toEqual([
      { x: 24, y: 68 },
      { x: 288, y: 68 },
      { x: 24, y: 204 },
    ])
    expect(grow).toEqual({ width: 600, height: 340 })
  })

  it("keeps the size when the cards fit", () => {
    const s = section("s", { width: 600, height: 400 })
    expect(gridIn([s], s, 2).grow).toBeNull()
  })
})

describe("asShown", () => {
  it("names a project section after its project and closes an archived one's", () => {
    const shown = asShown(
      [
        section("b", {
          projectId: 4,
          data: { name: "stale", collapsed: false },
        }),
        section("o", { projectId: 5 }),
        section("plain"),
        section("gone", {
          projectId: 99,
          data: { name: "Last", collapsed: false },
        }),
      ],
      projectById
    ) as Section[]
    expect(shown.map((s) => [s.data.name, s.closed ?? false])).toEqual([
      ["Backend", false],
      ["Old", true],
      ["plain", false],
      ["Last", false],
    ])
  })
})
