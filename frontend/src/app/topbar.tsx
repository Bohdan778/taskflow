import { PlusIcon, SearchIcon } from "lucide-react"
import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { isSearchShortcut } from "@/features/search/search"
import { SearchDialog } from "@/features/search/search-dialog"
import { NewTaskDialog } from "@/features/tasks/new-task-dialog"

/** Macs say Cmd+K; the shortcut works with Ctrl+K there too. */
const SHORTCUT_HINT =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.userAgent)
    ? "⌘K"
    : "Ctrl K"

/**
 * The bar over every logged-in page: the navigation button, search (also
 * Ctrl+K or Cmd+K from anywhere) and New task.
 */
export function Topbar() {
  const [searchOpen, setSearchOpen] = useState(false)
  const [newTaskOpen, setNewTaskOpen] = useState(false)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!isSearchShortcut(event)) return
      event.preventDefault()
      setSearchOpen(true)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  return (
    <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b bg-background/85 px-2 backdrop-blur md:gap-3 md:px-4">
      {/* 44 px on phones: a comfortable touch target. */}
      <SidebarTrigger className="max-md:size-11" />
      <span className="font-semibold tracking-tight md:hidden">TaskFlow</span>
      <Button
        variant="outline"
        aria-label="Search"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setSearchOpen(true)}
        className="ml-auto bg-card text-muted-foreground max-md:size-11 max-md:p-0 md:ml-0 md:w-full md:max-w-sm md:justify-start"
      >
        <SearchIcon aria-hidden="true" />
        <span className="max-md:hidden">Search</span>
        <kbd
          aria-hidden="true"
          className="ml-auto rounded border bg-muted px-1.5 font-sans text-xs max-md:hidden"
        >
          {SHORTCUT_HINT}
        </kbd>
      </Button>
      <Button
        aria-label="New task"
        onClick={() => setNewTaskOpen(true)}
        className="max-md:size-11 max-md:p-0 md:ml-auto"
      >
        <PlusIcon aria-hidden="true" data-icon="inline-start" />
        <span className="max-md:hidden">New task</span>
      </Button>
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
      <NewTaskDialog open={newTaskOpen} onOpenChange={setNewTaskOpen} />
    </header>
  )
}
