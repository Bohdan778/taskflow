import {
  CopyIcon,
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
import {
  useDeleteCanvas,
  useDuplicateCanvas,
  type Canvas,
} from "@/features/canvas/api"
import { CanvasDialog, canvasErrorFrom } from "@/features/canvas/canvas-dialog"

/** The attribute that finds a canvas's menu button, to give it focus. */
const MENU_ATTRIBUTE = "data-canvas-menu"

type MenuProps = {
  canvas: Canvas
  onRename(): void
  onDuplicate(): void
  onDelete(): void
}

/** A canvas's menu: Rename, Duplicate, Delete (spec 5.2). */
function CanvasMenu({ canvas, onRename, onDuplicate, onDelete }: MenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for "${canvas.name}"`}
            {...{ [MENU_ATTRIBUTE]: canvas.id }}
          />
        }
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuItem onClick={onRename}>
          <PencilIcon aria-hidden="true" />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onDuplicate}>
          <CopyIcon aria-hidden="true" />
          Duplicate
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
  /** Where focus goes once a canvas is deleted: its card is gone. */
  heading: RefObject<HTMLElement | null>
}

/**
 * What the list needs to act on canvases: a menu per canvas, the dialogs
 * those open, a polite announcement of what was done and an alert for what
 * failed. It lives in the page, not in a card: the dialogs and the outcome
 * must outlast a deleted card.
 */
export function useCanvasActions({ heading }: Options) {
  // The dialog's canvas: "new" to create one, null while it is closed.
  const [editing, setEditing] = useState<Canvas | "new" | null>(null)
  // The canvas the delete dialog asks about. It stays set while the dialog
  // closes, so the dialog does not go blank during its exit animation.
  const [deleting, setDeleting] = useState<Canvas | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState("")
  const [failure, setFailure] = useState<Failure | null>(null)
  // The canvas whose menu gets focus once its card is on screen: a copy.
  const focusMenu = useRef<number | null>(null)
  const deleted = useRef(false)
  const duplicate = useDuplicateCanvas()
  const remove = useDeleteCanvas()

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

  function copy(canvas: Canvas) {
    start()
    duplicate
      .mutateAsync(canvas.id)
      .then((created) => {
        focusMenu.current = created.id
        setAnnouncement(`Duplicated "${canvas.name}" as "${created.name}"`)
      })
      .catch((error: unknown) =>
        setFailure({
          title: `Could not duplicate "${canvas.name}"`,
          message: canvasErrorFrom(error),
        })
      )
  }

  function confirmDelete() {
    if (!deleting || !deleteOpen) return
    const canvas = deleting
    setDeleteError(null)
    remove
      .mutateAsync(canvas.id)
      .then(() => {
        deleted.current = true
        setDeleteOpen(false)
        setAnnouncement(`Deleted "${canvas.name}"`)
      })
      .catch((error: unknown) => setDeleteError(canvasErrorFrom(error)))
  }

  function menuFor(canvas: Canvas) {
    return (
      <CanvasMenu
        canvas={canvas}
        onRename={() => {
          start()
          setEditing(canvas)
        }}
        onDuplicate={() => copy(canvas)}
        onDelete={() => {
          start()
          deleted.current = false
          setDeleteError(null)
          setDeleting(canvas)
          setDeleteOpen(true)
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
        <CanvasDialog
          canvas={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(canvas, kind) => {
            setEditing(null)
            setAnnouncement(
              `${kind === "created" ? "Created" : "Saved"} "${canvas.name}"`
            )
          }}
        />
      )}
      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setDeleteOpen(false)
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
                  The canvas and its layout are deleted. Your tasks stay.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {deleteError && (
                <Alert variant="destructive">
                  <AlertTitle>{deleteError}</AlertTitle>
                </Alert>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={remove.isPending}>
                  Keep canvas
                </AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={remove.isPending}
                  onClick={confirmDelete}
                >
                  {remove.isPending && (
                    <Spinner data-icon="inline-start" aria-hidden="true" />
                  )}
                  Delete canvas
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
    openNew() {
      start()
      setEditing("new")
    },
  }
}
