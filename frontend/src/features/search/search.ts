import { NAV_ITEMS, SETTINGS_ITEM, type NavItem } from "@/app/nav-items"
import type { Task } from "@/features/tasks/board"

/** Enough to pick from; a longer list only means more scrolling. */
export const TASK_RESULTS_MAX = 8

export const SEARCH_PAGES: NavItem[] = [...NAV_ITEMS, SETTINGS_ITEM]

export type SearchResults = { pages: NavItem[]; tasks: Task[] }

/**
 * What the search shows for a query: pages whose name, and tasks whose
 * title, contain it anywhere, ignoring case (Ukrainian titles too). An
 * empty query lists the pages only, as a quick way to move around.
 */
export function search(query: string, tasks: Task[]): SearchResults {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return { pages: SEARCH_PAGES, tasks: [] }
  const has = (text: string) => text.toLocaleLowerCase().includes(needle)
  return {
    pages: SEARCH_PAGES.filter((page) => has(page.label)),
    tasks: tasks.filter((task) => has(task.title)).slice(0, TASK_RESULTS_MAX),
  }
}

/** Ctrl+K, or Cmd+K on a Mac; by key position too, for a Cyrillic layout. */
export function isSearchShortcut(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
    return false
  }
  return event.key.toLowerCase() === "k" || event.code === "KeyK"
}
