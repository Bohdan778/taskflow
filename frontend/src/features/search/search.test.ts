import { describe, expect, it } from "vitest"

import {
  isSearchShortcut,
  search,
  SEARCH_PAGES,
  TASK_RESULTS_MAX,
} from "@/features/search/search"
import { task } from "@/test/tasks"

describe("search", () => {
  it("lists only the pages for an empty query", () => {
    expect(search("  ", [task({ title: "Buy milk" })])).toEqual({
      pages: SEARCH_PAGES,
      tasks: [],
    })
  })

  it("matches any part of a title or page name, ignoring case", () => {
    const tasks = [
      task({ title: "Купити МОЛОКО" }),
      task({ title: "Write spec" }),
    ]
    const results = search("молоко", tasks)
    expect(results.tasks.map((item) => item.title)).toEqual(["Купити МОЛОКО"])
    expect(results.pages).toEqual([])
    expect(search("SET", []).pages.map((page) => page.label)).toEqual([
      "Settings",
    ])
  })

  it("keeps the board order and stops at the limit", () => {
    const tasks = Array.from({ length: 12 }, (_, index) =>
      task({ title: `Note ${index}` })
    )
    const found = search("note", tasks).tasks
    expect(found).toHaveLength(TASK_RESULTS_MAX)
    expect(found[0].title).toBe("Note 0")
  })
})

describe("isSearchShortcut", () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init)

  it("takes Ctrl+K and Cmd+K, also on a Cyrillic layout", () => {
    expect(isSearchShortcut(key({ key: "k", ctrlKey: true }))).toBe(true)
    expect(isSearchShortcut(key({ key: "K", metaKey: true }))).toBe(true)
    expect(
      isSearchShortcut(key({ key: "л", code: "KeyK", ctrlKey: true }))
    ).toBe(true)
  })

  it("leaves other keys alone", () => {
    expect(isSearchShortcut(key({ key: "k" }))).toBe(false)
    expect(
      isSearchShortcut(key({ key: "k", ctrlKey: true, shiftKey: true }))
    ).toBe(false)
    expect(isSearchShortcut(key({ key: "j", ctrlKey: true }))).toBe(false)
  })
})
