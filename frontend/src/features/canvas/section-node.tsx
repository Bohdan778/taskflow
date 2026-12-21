/**
 * A section on the canvas (#218, spec 6.3): a frame with a name that
 * groups the items lying in it.
 *
 * Only the header takes the pointer: it selects and drags the section
 * (with what it holds, which the editor moves along). The inside lets
 * clicks through to the canvas, so a selection rectangle can start in a
 * section and the cards in it stay easy to reach. The chevron collapses
 * the section to its header with "N items"; a double click on the name or
 * the pencil renames it. Selected and open, the corner handle resizes it.
 *
 * A project section (#219, spec 6.5) shows its project's name and colour,
 * a folder icon and "Project section"; its name follows the project's, so
 * it is not renamed here. An archived project's section is grey, says
 * "Archived project" and takes no task card.
 */
import {
  NodeResizeControl,
  ResizeControlVariant,
  type Node,
  type NodeProps,
} from "@xyflow/react"
import { cn } from "cn"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  PencilIcon,
} from "lucide-react"
import { memo, useRef, useState, type KeyboardEvent } from "react"

import { ConnectorHandles } from "@/features/canvas/connector-edge"
import { SECTION_HEADER } from "@/features/canvas/sections"
import { SECTION_MIN_HEIGHT, SECTION_MIN_WIDTH } from "@/features/canvas/sync"

/** A section's name is at most this long, as the API checks it. */
export const SECTION_NAME_MAX = 100

export type SectionNodeData = {
  name: string
  collapsed: boolean
  /** Items in it, also in a section of it ("N items" when collapsed). */
  count: number
  /** An item dragged over it would land in it. */
  target: boolean
  /** What landing there does, when it moves a task ("Move to Backend"). */
  targetLabel?: string
  /** A project section's project, as the project list has it now. */
  project?: { color: string | null; archived: boolean }
  /**
   * A project section (it has a project_id), also while the project list
   * loads: its name is the project's, so it is never renamed here.
   */
  isProject?: boolean
  /** The name is being edited. */
  editing: boolean
  onEdit(clientId: string): void
  /** A new name, or null when editing was cancelled. */
  onRename(clientId: string, name: string | null): void
  onToggle(clientId: string): void
  /**
   * The view without editing (#227): no Collapse, Expand or Rename, which
   * would change the canvas.
   */
  viewOnly?: boolean
}

export type SectionNode = Node<SectionNodeData, "section">

function NameField({
  name,
  onDone,
}: {
  name: string
  onDone(name: string | null): void
}) {
  const [draft, setDraft] = useState(name)
  // Enter or Escape ended the edit: the blur that follows changes nothing.
  const ended = useRef(false)
  function end(next: string | null) {
    if (ended.current) return
    ended.current = true
    const trimmed = next?.trim() ?? ""
    onDone(trimmed === "" || trimmed === name ? null : trimmed)
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // The canvas's own keys (Delete takes the section off) stay out.
    event.stopPropagation()
    if (event.key !== "Enter" && event.key !== "Escape") return
    end(event.key === "Enter" ? draft : null)
    // The field goes away: focus goes back to the canvas, not the page, so
    // its keys work at once.
    event.currentTarget
      .closest<HTMLElement>(".canvas-editor")
      ?.focus({ preventScroll: true })
  }
  return (
    <input
      aria-label="Section name"
      // Asked for by the user (a new section, Rename): focus goes here.
      autoFocus
      maxLength={SECTION_NAME_MAX}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => end(draft)}
      onKeyDown={onKeyDown}
      onFocus={(event) => event.target.select()}
      className="nodrag h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    />
  )
}

export const SectionCardNode = memo(function SectionCardNode({
  id,
  data,
  selected,
}: NodeProps<SectionNode>) {
  const { name, collapsed, count, target, editing, project } = data
  const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon
  const archived = project?.archived ?? false
  return (
    <>
      <section
        aria-label={`${project ? "Project section" : "Section"}: ${name}`}
        data-collapsed={collapsed || undefined}
        data-project={project ? (archived ? "archived" : "active") : undefined}
        className={cn(
          "canvas-section flex h-full w-full flex-col rounded-xl border-2 border-dashed border-muted-foreground/40 bg-muted/30",
          project && !archived && "border-solid",
          archived &&
            "border-muted-foreground/30 bg-muted/60 text-muted-foreground",
          collapsed && "border-solid bg-card",
          selected && "border-solid border-ring",
          target && "border-solid border-primary bg-primary/10"
        )}
        // The project's own colour, chosen by the user, on the frame.
        style={
          project?.color && !archived && !target && !selected
            ? { borderColor: project.color }
            : undefined
        }
      >
        <header
          className="canvas-section-header flex shrink-0 items-center gap-1.5 px-2"
          style={{ height: SECTION_HEADER - 4 }}
        >
          {!data.viewOnly && (
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={`${collapsed ? "Expand" : "Collapse"} section: ${name}`}
              title={collapsed ? "Expand" : "Collapse"}
              onClick={() => data.onToggle(id)}
              onDoubleClick={(event) => event.stopPropagation()}
              className="nodrag flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <Chevron aria-hidden="true" className="size-4" />
            </button>
          )}
          {project && (
            <FolderIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
              style={
                project.color && !archived
                  ? { color: project.color }
                  : undefined
              }
            />
          )}
          {project ? (
            <>
              <h3 className="min-w-0 truncate text-sm font-semibold">{name}</h3>
              <span className="shrink-0 rounded-sm border px-1.5 text-xs whitespace-nowrap text-muted-foreground">
                {archived ? "Archived project" : "Project section"}
              </span>
            </>
          ) : editing && !data.isProject && !data.viewOnly ? (
            <NameField name={name} onDone={(next) => data.onRename(id, next)} />
          ) : data.isProject || data.viewOnly ? (
            <h3 className="min-w-0 truncate text-sm font-semibold">{name}</h3>
          ) : (
            <>
              <h3
                className="min-w-0 truncate text-sm font-semibold"
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  data.onEdit(id)
                }}
              >
                {name}
              </h3>
              <button
                type="button"
                aria-label={`Rename section: ${name}`}
                title="Rename"
                onClick={() => data.onEdit(id)}
                onDoubleClick={(event) => event.stopPropagation()}
                className="nodrag flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <PencilIcon aria-hidden="true" className="size-3.5" />
              </button>
            </>
          )}
          {collapsed && (
            <span className="ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground">
              {count === 1 ? "1 item" : `${count} items`}
            </span>
          )}
          {target && !collapsed && (
            <span className="ml-auto shrink-0 text-xs font-medium text-primary">
              {data.targetLabel ?? "Move here"}
            </span>
          )}
        </header>
      </section>
      <ConnectorHandles />
      {selected && !collapsed && (
        <NodeResizeControl
          variant={ResizeControlVariant.Handle}
          position="bottom-right"
          minWidth={SECTION_MIN_WIDTH}
          minHeight={SECTION_MIN_HEIGHT}
          className="nodrag canvas-resize-handle"
        />
      )}
    </>
  )
})
