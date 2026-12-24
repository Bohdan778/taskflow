import { ArchiveRestoreIcon, ChevronDownIcon, Trash2Icon } from "lucide-react"
import { useId, useState } from "react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { QueryState } from "@/components/query-state"
import { useArchivedHabits, type Habit } from "@/features/habits/api"
import { HabitBadge } from "@/features/habits/habit-look"
import { frequencyText } from "@/features/habits/schedule"

type ArchivedHabitsProps = {
  /** The id of the habit being restored, if any. */
  restoring: number | null
  onRestore(habit: Habit): void
  onDelete(habit: Habit): void
}

/**
 * The archive under the week, shut until opened: archived habits keep
 * their marks and come back last in the list when restored (#263).
 */
export function ArchivedHabits({
  restoring,
  onRestore,
  onDelete,
}: ArchivedHabitsProps) {
  const [open, setOpen] = useState(false)
  const archived = useArchivedHabits(open)
  const id = useId()
  return (
    <section className="flex touch-targets max-w-2xl flex-col gap-2">
      <Button
        variant="ghost"
        className="self-start"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronDownIcon
          data-icon="inline-start"
          aria-hidden="true"
          className={cn("transition-transform", !open && "-rotate-90")}
        />
        Archived habits
      </Button>
      <div id={id} hidden={!open}>
        {open && (
          <QueryState
            query={archived}
            errorTitle="Could not load archived habits"
            loading={<Skeleton className="h-12 w-full" />}
            isEmpty={(list) => list.length === 0}
            empty={
              <p className="px-3 text-sm text-muted-foreground">
                No archived habits.
              </p>
            }
          >
            {(list) => (
              <ul aria-label="Archived habits" className="flex flex-col gap-2">
                {list.map((habit) => (
                  <li
                    key={habit.id}
                    className="flex items-center gap-3 rounded-lg border p-3"
                  >
                    <HabitBadge color={habit.color} icon={habit.icon} />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{habit.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {frequencyText(habit)}
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Restore ${habit.name}`}
                      disabled={restoring === habit.id}
                      focusableWhenDisabled
                      onClick={() => onRestore(habit)}
                    >
                      <ArchiveRestoreIcon
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      Restore
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete ${habit.name}`}
                      onClick={() => onDelete(habit)}
                    >
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </QueryState>
        )}
      </div>
    </section>
  )
}
