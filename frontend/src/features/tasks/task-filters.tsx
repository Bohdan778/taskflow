import { XIcon } from "lucide-react"
import { useId } from "react"

import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Toggle } from "@/components/ui/toggle"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { Project } from "@/features/tasks/api"
import {
  filteredProject,
  PRIORITIES,
  type Filters,
} from "@/features/tasks/board"

type TaskFiltersProps = {
  filters: Filters
  /** Undefined while they load. */
  projects: Project[] | undefined
  onChange(filters: Filters): void
}

/** Project, priority and overdue filters; the page keeps them in the URL. */
export function TaskFilters({ filters, projects, onChange }: TaskFiltersProps) {
  const projectId = useId()
  const priorityId = useId()
  const active =
    filters.project !== null ||
    filters.priorities.length > 0 ||
    Boolean(filters.overdue)
  // A link may name a project the user does not have: say so, rather than
  // show "All projects" over an empty board.
  const unknown = filteredProject(filters, projects) === "unknown"

  return (
    <div className="flex touch-targets flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex items-center gap-2">
        <label htmlFor={projectId} className="text-sm text-muted-foreground">
          Project
        </label>
        <NativeSelect
          id={projectId}
          size="sm"
          value={filters.project === null ? "" : String(filters.project)}
          onChange={(event) => {
            const value = event.target.value
            onChange({
              ...filters,
              project:
                value === "" ? null : value === "none" ? "none" : Number(value),
            })
          }}
        >
          <NativeSelectOption value="">All projects</NativeSelectOption>
          <NativeSelectOption value="none">No project</NativeSelectOption>
          {unknown && (
            <NativeSelectOption value={String(filters.project)}>
              Unknown project
            </NativeSelectOption>
          )}
          {(projects ?? []).map((project) => (
            <NativeSelectOption key={project.id} value={String(project.id)}>
              {project.status === "archived"
                ? `${project.name} (archived)`
                : project.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {/* The label goes above the five 44 px buttons on a 320 px phone. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span id={priorityId} className="text-sm text-muted-foreground">
          Priority
        </span>
        <ToggleGroup
          aria-labelledby={priorityId}
          multiple
          variant="outline"
          size="sm"
          value={filters.priorities.map(String)}
          onValueChange={(values: string[]) =>
            onChange({
              ...filters,
              priorities: values.map(Number).sort((a, b) => a - b),
            })
          }
        >
          {PRIORITIES.map((priority) => (
            <ToggleGroupItem key={priority} value={String(priority)}>
              P{priority}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <Toggle
        variant="outline"
        size="sm"
        pressed={Boolean(filters.overdue)}
        onPressedChange={(overdue) => onChange({ ...filters, overdue })}
      >
        Overdue
      </Toggle>
      {active && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onChange({ project: null, priorities: [] })}
        >
          <XIcon data-icon="inline-start" aria-hidden="true" />
          Clear filters
        </Button>
      )}
    </div>
  )
}
