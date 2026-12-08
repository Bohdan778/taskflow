import { describe, expect, it } from "vitest"

import {
  applyMove,
  filteredProject,
  groupByStatus,
  matchesFilters,
  moveInColumns,
  moveOf,
  newTaskDefaults,
  parseFilters,
  putBack,
  replaceTask,
  sameSpot,
  type Filters,
  type Task,
} from "@/features/tasks/board"
import { task } from "@/test/tasks"

const ids = (list: Task[]) => list.map((t) => t.id)

describe("groupByStatus", () => {
  it("keeps the order of the list in each column and leaves archived out", () => {
    const cols = groupByStatus([
      task({ id: 1, status: "done" }),
      task({ id: 2, status: "todo" }),
      task({ id: 3, status: "archived" }),
      task({ id: 4, status: "todo" }),
      task({ id: 5, status: "in_progress" }),
    ])
    expect(ids(cols.todo)).toEqual([2, 4])
    expect(ids(cols.in_progress)).toEqual([5])
    expect(ids(cols.done)).toEqual([1])
  })
})

describe("applyMove", () => {
  const board = [
    task({ id: 1, status: "todo" }),
    task({ id: 2, status: "todo" }),
    task({ id: 3, status: "in_progress" }),
    task({ id: 4, status: "in_progress" }),
  ]

  it("puts the task right below after_id and sets its status", () => {
    const next = applyMove(board, {
      task_id: 1,
      status: "in_progress",
      after_id: 3,
    })
    const cols = groupByStatus(next)
    expect(ids(cols.todo)).toEqual([2])
    expect(ids(cols.in_progress)).toEqual([3, 1, 4])
    expect(next.find((t) => t.id === 1)!.status).toBe("in_progress")
  })

  it("puts the task at the top of the column when after_id is null", () => {
    const cols = groupByStatus(
      applyMove(board, { task_id: 4, status: "todo", after_id: null })
    )
    expect(ids(cols.todo)).toEqual([4, 1, 2])
    expect(ids(cols.in_progress)).toEqual([3])
  })

  it("moves a task into an empty column", () => {
    const cols = groupByStatus(
      applyMove(board, { task_id: 2, status: "done", after_id: null })
    )
    expect(ids(cols.done)).toEqual([2])
    expect(ids(cols.todo)).toEqual([1])
  })

  it("reorders within a column", () => {
    const cols = groupByStatus(
      applyMove(board, { task_id: 1, status: "todo", after_id: 2 })
    )
    expect(ids(cols.todo)).toEqual([2, 1])
  })

  it("lands right below the anchor even with hidden tasks after it", () => {
    // 6 and 7 are hidden by a filter; the server puts 1 right below 5,
    // above them, and so must the cache.
    const full = [
      task({ id: 1, status: "todo" }),
      task({ id: 5, status: "done" }),
      task({ id: 6, status: "done" }),
      task({ id: 7, status: "done" }),
      task({ id: 8, status: "done" }),
    ]
    const cols = groupByStatus(
      applyMove(full, { task_id: 1, status: "done", after_id: 5 })
    )
    expect(ids(cols.done)).toEqual([5, 1, 6, 7, 8])
  })

  it("leaves the other tasks and the input untouched", () => {
    const next = applyMove(board, {
      task_id: 1,
      status: "done",
      after_id: null,
    })
    expect(next.find((t) => t.id === 3)).toBe(board[2])
    expect(board[0].status).toBe("todo")
  })
})

describe("putBack", () => {
  const before = [
    task({ id: 1, status: "todo" }),
    task({ id: 2, status: "todo" }),
    task({ id: 3, status: "todo" }),
    task({ id: 4, status: "in_progress" }),
  ]

  it("puts the task back where it was and keeps a later move", () => {
    let board = applyMove(before, {
      task_id: 2,
      status: "in_progress",
      after_id: 4,
    })
    board = applyMove(board, { task_id: 3, status: "done", after_id: null })

    const cols = groupByStatus(putBack(board, before, 2))
    expect(ids(cols.todo)).toEqual([1, 2])
    expect(ids(cols.in_progress)).toEqual([4])
    expect(ids(cols.done)).toEqual([3])
    expect(putBack(board, before, 2).find((t) => t.id === 2)!.status).toBe(
      "todo"
    )
  })

  it("goes below the nearest card above it that is still in its column", () => {
    let board = applyMove(before, {
      task_id: 3,
      status: "done",
      after_id: null,
    })
    board = applyMove(board, { task_id: 2, status: "in_progress", after_id: 4 })

    expect(ids(groupByStatus(putBack(board, before, 3)).todo)).toEqual([1, 3])
  })

  it("goes to the top of its column when no card above it is left there", () => {
    let board = applyMove(before, {
      task_id: 2,
      status: "done",
      after_id: null,
    })
    board = applyMove(board, { task_id: 1, status: "in_progress", after_id: 4 })

    expect(ids(groupByStatus(putBack(board, before, 2)).todo)).toEqual([2, 3])
  })

  it("keeps a task added to the board since", () => {
    const board = [
      ...applyMove(before, { task_id: 1, status: "done", after_id: null }),
      task({ id: 9, status: "todo" }),
    ]

    expect(ids(groupByStatus(putBack(board, before, 1)).todo)).toEqual([
      1, 2, 3, 9,
    ])
  })

  it("leaves the board as is for a task it did not have before", () => {
    const board = [...before, task({ id: 9, status: "done" })]
    expect(putBack(board, before, 9)).toBe(board)
  })
})

describe("moveInColumns and moveOf", () => {
  const cols = groupByStatus([
    task({ id: 1, status: "todo" }),
    task({ id: 2, status: "todo" }),
    task({ id: 3, status: "in_progress" }),
  ])

  it("moves a card to another column at an index", () => {
    const next = moveInColumns(cols, 2, { status: "in_progress", index: 1 })
    expect(ids(next.todo)).toEqual([1])
    expect(ids(next.in_progress)).toEqual([3, 2])
    expect(moveOf(next, 2)).toEqual({ status: "in_progress", after_id: 3 })
  })

  it("gives after_id null for the first card of a column", () => {
    const next = moveInColumns(cols, 3, { status: "todo", index: 0 })
    expect(moveOf(next, 3)).toEqual({ status: "todo", after_id: null })
  })

  it("moves within a column", () => {
    const next = moveInColumns(cols, 1, { status: "todo", index: 1 })
    expect(ids(next.todo)).toEqual([2, 1])
    expect(moveOf(next, 1)).toEqual({ status: "todo", after_id: 2 })
  })
})

describe("sameSpot", () => {
  it("compares status and after_id", () => {
    expect(
      sameSpot(
        { status: "todo", after_id: null },
        { status: "todo", after_id: null }
      )
    ).toBe(true)
    expect(
      sameSpot({ status: "todo", after_id: 1 }, { status: "done", after_id: 1 })
    ).toBe(false)
    expect(
      sameSpot({ status: "todo", after_id: 1 }, { status: "todo", after_id: 2 })
    ).toBe(false)
  })
})

describe("filters", () => {
  it("reads the project and the priorities, ignoring invalid values", () => {
    expect(
      parseFilters(new URLSearchParams("project=2&priority=1,9,x,3"))
    ).toEqual({ project: 2, priorities: [1, 3] })
    expect(parseFilters(new URLSearchParams("project=none"))).toEqual({
      project: "none",
      priorities: [],
    })
    expect(parseFilters(new URLSearchParams("project=abc"))).toEqual({
      project: null,
      priorities: [],
    })
  })

  it("matches tasks by project and priority", () => {
    const inProject = task({ project_id: 2, priority: 1 })
    const loose = task({ project_id: null, priority: 3 })
    const all = { project: null, priorities: [] }
    // Only the overdue filter looks at the day.
    const matches = (item: Task, filters: Filters) =>
      matchesFilters(item, filters, new Date("2026-12-08T00:00:00Z"))
    expect(matches(inProject, all)).toBe(true)
    expect(matches(inProject, { ...all, project: 2 })).toBe(true)
    expect(matches(loose, { ...all, project: 2 })).toBe(false)
    expect(matches(loose, { ...all, project: "none" })).toBe(true)
    expect(matches(inProject, { ...all, project: "none" })).toBe(false)
    expect(matches(inProject, { ...all, priorities: [1, 2] })).toBe(true)
    expect(matches(loose, { ...all, priorities: [1, 2] })).toBe(false)
  })
})

describe("filteredProject", () => {
  const work = { id: 2, status: "active" }
  const filters = (project: number | "none" | null) => ({
    project,
    priorities: [],
  })

  it("is null unless the filter names a project", () => {
    expect(filteredProject(filters(null), [work])).toBeNull()
    expect(filteredProject(filters("none"), [work])).toBeNull()
  })

  it("is null while the projects are loading", () => {
    expect(filteredProject(filters(999), undefined)).toBeNull()
  })

  it("is unknown for a project the user does not have", () => {
    expect(filteredProject(filters(999), [work])).toBe("unknown")
  })

  it("is the project the filter names", () => {
    expect(filteredProject(filters(2), [work])).toBe(work)
  })
})

describe("newTaskDefaults", () => {
  it("gives the default priority without filters", () => {
    expect(newTaskDefaults({ project: null, priorities: [] })).toEqual({
      priority: 3,
    })
  })

  it("puts the task into the filtered project", () => {
    expect(newTaskDefaults({ project: 2, priorities: [] })).toEqual({
      project_id: 2,
      priority: 3,
    })
    expect(newTaskDefaults({ project: "none", priorities: [] })).toEqual({
      priority: 3,
    })
  })

  it("keeps the default priority when the filter shows it", () => {
    expect(newTaskDefaults({ project: null, priorities: [2, 3] })).toEqual({
      priority: 3,
    })
  })

  it("takes the highest filtered priority otherwise", () => {
    expect(newTaskDefaults({ project: null, priorities: [2, 1] })).toEqual({
      priority: 1,
    })
  })
})

describe("replaceTask", () => {
  const board = [task({ id: 1 }), task({ id: 2 }), task({ id: 3 })]

  it("puts the new version of the task in its place", () => {
    const next = replaceTask(board, task({ id: 2, title: "Renamed" }))
    expect(ids(next)).toEqual([1, 2, 3])
    expect(next[1].title).toBe("Renamed")
    expect(next[0]).toBe(board[0])
  })

  it("leaves the board as it is when the task is not on it", () => {
    expect(replaceTask(board, task({ id: 9 }))).toBe(board)
  })
})
