import {
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  SearchIcon,
} from "lucide-react"
import { useId, useState, type KeyboardEvent, type ReactNode } from "react"
import { useNavigate } from "react-router"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { search } from "@/features/search/search"
import { useBoardTasks, type TaskStatus } from "@/features/tasks/api"
import { cn } from "@/lib/utils"

type SearchDialogProps = {
  open: boolean
  onOpenChange(open: boolean): void
}

/**
 * Search over the app's pages and the tasks on the board (To do, In
 * progress, Done; archived tasks are not here). A combobox: the arrow keys
 * move through the results, Enter opens the one marked, Escape closes.
 */
export function SearchDialog({ open, onOpenChange }: SearchDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* Mounted only while open, so the board loads only for a search. */}
        {open && <SearchBox onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

type Result = {
  id: string
  label: string
  /** Said after the label, e.g. that a task is done. */
  note?: string
  icon: ReactNode
  to: string
}

/** A task's status at a glance, as icon and words; open tasks need none. */
const STATUS: Partial<Record<TaskStatus, { icon: ReactNode; note: string }>> = {
  in_progress: {
    icon: <CircleDotIcon aria-hidden="true" />,
    note: "In progress",
  },
  done: { icon: <CircleCheckIcon aria-hidden="true" />, note: "Done" },
}

function SearchBox({ onDone }: { onDone(): void }) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const navigate = useNavigate()
  const board = useBoardTasks()
  const listId = useId()
  const optionId = useId()

  const found = search(query, board.data ?? [])
  const pages: Result[] = found.pages.map(({ to, label, icon: Icon }) => ({
    id: `page-${to}`,
    label,
    to,
    icon: <Icon aria-hidden="true" />,
  }))
  const tasks: Result[] = found.tasks.map((task) => ({
    id: `task-${task.id}`,
    label: task.title,
    to: `/tasks/${task.id}`,
    note: STATUS[task.status]?.note,
    icon: STATUS[task.status]?.icon ?? <CircleIcon aria-hidden="true" />,
  }))
  const results = [...pages, ...tasks]
  const current = Math.min(active, results.length - 1)

  function choose(result: Result | undefined) {
    if (!result) return
    onDone()
    void navigate(result.to)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (results.length === 0) return
      const step = event.key === "ArrowDown" ? 1 : -1
      setActive((current + step + results.length) % results.length)
    } else if (event.key === "Enter") {
      event.preventDefault()
      choose(results[current])
    }
  }

  const searchingTasks = query.trim() !== "" && board.isPending
  let status: string | null = null
  if (board.isError && query.trim()) status = "Tasks could not be loaded"
  else if (results.length === 0 && !searchingTasks) status = "Nothing found"

  function group(label: string, items: Result[], offset: number) {
    if (items.length === 0) return null
    return (
      <div role="group" aria-label={label} className="py-1">
        <div
          aria-hidden="true"
          className="px-3 pt-1 pb-1.5 text-xs font-medium text-muted-foreground"
        >
          {label}
        </div>
        {items.map((item, index) => {
          const selected = offset + index === current
          const id = `${optionId}-${offset + index}`
          return (
            <div
              key={item.id}
              id={id}
              role="option"
              aria-selected={selected}
              aria-labelledby={`${id}-label`}
              aria-describedby={item.note ? `${id}-note` : undefined}
              onMouseMove={() => setActive(offset + index)}
              onClick={() => choose(item)}
              className={cn(
                "mx-1 flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
                selected && "bg-accent text-accent-foreground"
              )}
            >
              {item.icon}
              <span id={`${id}-label`} className="truncate">
                {item.label}
              </span>
              {item.note && (
                <span
                  id={`${id}-note`}
                  className="ml-auto shrink-0 text-xs text-muted-foreground"
                >
                  {item.note}
                </span>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <>
      <div className="flex items-center gap-2 border-b px-3">
        <SearchIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <input
          autoFocus
          role="combobox"
          aria-label="Search"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            results.length > 0 ? `${optionId}-${current}` : undefined
          }
          value={query}
          placeholder="Search tasks and pages"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          className="h-12 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
        />
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Results"
        className="max-h-[min(60vh,24rem)] overflow-y-auto py-1"
      >
        {group("Pages", pages, 0)}
        {group("Tasks", tasks, pages.length)}
      </div>
      {status && (
        <p
          role="status"
          className="px-4 pt-1 pb-4 text-sm text-muted-foreground"
        >
          {status}
        </p>
      )}
    </>
  )
}
