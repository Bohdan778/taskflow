import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  MoreHorizontalIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import { useEffect, useRef, useState, type RefObject } from "react"

import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { formErrorFrom } from "@/features/auth/validation"
import { useDeleteProject, useSetProjectStatus } from "@/features/projects/api"
import { ProjectDialog } from "@/features/projects/project-dialog"
import type { Project } from "@/features/tasks/api"
import { ApiError } from "@/lib/api"

/** The attribute that finds a project's menu button, to give it focus. */
const MENU_ATTRIBUTE = "data-project-menu"

type MenuProps = {
  project: Project
  onEdit(): void
  onSetStatus(status: Project["status"]): void
  onDelete(): void
}

/** A project's menu: Edit, Archive or Restore, Delete. */
function ProjectMenu({ project, onEdit, onSetStatus, onDelete }: MenuProps) {
  const archived = project.status === "archived"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for "${project.name}"`}
            {...{ [MENU_ATTRIBUTE]: project.id }}
          />
        }
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuItem onClick={onEdit}>
          <PencilIcon aria-hidden="true" />
          Edit
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => onSetStatus(archived ? "active" : "archived")}
        >
          {archived ? (
            <ArchiveRestoreIcon aria-hidden="true" />
          ) : (
            <ArchiveIcon aria-hidden="true" />
          )}
          {archived ? "Restore" : "Archive"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          <Trash2Icon aria-hidden="true" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type Failure = { title: string; message: string }

type Options = {
  /** Where focus goes once a project is deleted: its card or page is gone. */
  heading: RefObject<HTMLElement | null>
  /** After a delete, e.g. to leave the deleted project's page. */
  onDeleted?(project: Project): void
}

/**
 * What a page needs to act on projects: a menu per project, the dialogs
 * those open, a polite announcement of what was done and an alert for what
 * failed. It lives in the page, not in a card: archiving moves the card to
 * the other list and deleting removes it, and the dialogs and the outcome
 * must outlast the card.
 */
export function useProjectActions({ heading, onDeleted }: Options) {
  // The edit dialog's project: "new" to create one, null while it is closed.
  const [editing, setEditing] = useState<Project | "new" | null>(null)
  const [deleting, setDeleting] = useState<Project | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState("")
  const [failure, setFailure] = useState<Failure | null>(null)
  // The project whose menu gets focus once its card is back on screen: an
  // archived card moves to the other list, and its button with it.
  const focusMenu = useRef<number | null>(null)
  const deleted = useRef(false)
  const setStatus = useSetProjectStatus()
  const remove = useDeleteProject()

  useEffect(() => {
    if (focusMenu.current === null) return
    const menu = document.querySelector<HTMLElement>(
      `[${MENU_ATTRIBUTE}="${focusMenu.current}"]`
    )
    if (menu) {
      focusMenu.current = null
      menu.focus()
    }
  })

  function start() {
    setAnnouncement("")
    setFailure(null)
  }

  function changeStatus(project: Project, status: Project["status"]) {
    start()
    const verb = status === "archived" ? "archive" : "restore"
    setStatus
      .mutateAsync({ id: project.id, status })
      .then(() => {
        focusMenu.current = project.id
        setAnnouncement(
          `${status === "archived" ? "Archived" : "Restored"} "${project.name}"`
        )
      })
      .catch((error: unknown) =>
        setFailure({
          title: `Could not ${verb} "${project.name}"`,
          message:
            error instanceof ApiError && error.status === 404
              ? "This project no longer exists."
              : formErrorFrom(error),
        })
      )
  }

  function confirmDelete() {
    if (!deleting) return
    const project = deleting
    setDeleteError(null)
    remove
      .mutateAsync(project.id)
      .then(() => {
        deleted.current = true
        setDeleting(null)
        setAnnouncement(`Deleted "${project.name}"`)
        onDeleted?.(project)
      })
      .catch((error: unknown) =>
        setDeleteError(
          error instanceof ApiError && error.status === 404
            ? "This project no longer exists."
            : formErrorFrom(error)
        )
      )
  }

  function menuFor(project: Project) {
    return (
      <ProjectMenu
        project={project}
        onEdit={() => {
          start()
          setEditing(project)
        }}
        onSetStatus={(status) => changeStatus(project, status)}
        onDelete={() => {
          start()
          deleted.current = false
          setDeleteError(null)
          setDeleting(project)
        }}
      />
    )
  }

  const elements = (
    <>
      {failure && (
        <Alert variant="destructive">
          <AlertTitle>{failure.title}</AlertTitle>
          <AlertDescription>{failure.message}</AlertDescription>
          <AlertAction>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Dismiss"
              onClick={() => setFailure(null)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </AlertAction>
        </Alert>
      )}
      {editing && (
        <ProjectDialog
          project={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(project, kind) => {
            setEditing(null)
            setAnnouncement(
              `${kind === "created" ? "Created" : "Saved"} "${project.name}"`
            )
          }}
        />
      )}
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setDeleting(null)
        }}
      >
        <AlertDialogContent
          finalFocus={() => (deleted.current ? heading.current : true)}
        >
          {deleting && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete "{deleting.name}"?</AlertDialogTitle>
                <AlertDialogDescription>
                  Its tasks stay, without a project.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {deleteError && (
                <Alert variant="destructive">
                  <AlertTitle>{deleteError}</AlertTitle>
                </Alert>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel>Keep project</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={remove.isPending}
                  onClick={confirmDelete}
                >
                  {remove.isPending && (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  )}
                  Delete project
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
      {/* In the page from the start: a live region added with its text
          would not be read. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </>
  )

  return {
    menuFor,
    elements,
    /** Says something done elsewhere, e.g. a delete on the project's page. */
    announce: setAnnouncement,
    openNew() {
      start()
      setEditing("new")
    },
  }
}
