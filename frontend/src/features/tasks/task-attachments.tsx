import { DownloadIcon, FileIcon, PaperclipIcon, Trash2Icon } from "lucide-react"
import { useId, useRef, useState, type ChangeEvent } from "react"

import { Alert, AlertTitle } from "@/components/ui/alert"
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
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { formErrorFrom } from "@/features/auth/validation"
import {
  downloadAttachment,
  useAttachments,
  useDeleteAttachment,
  useUploadAttachment,
  type Attachment,
} from "@/features/tasks/api"
import { ApiError } from "@/lib/api"
import { describeError } from "@/lib/api/errors"

/** What the server accepts (app/modules/tasks/files.py). */
export const ALLOWED_EXTENSIONS = [
  "csv",
  "docx",
  "gif",
  "jpeg",
  "jpg",
  "md",
  "odp",
  "ods",
  "odt",
  "pdf",
  "png",
  "pptx",
  "rtf",
  "txt",
  "webp",
  "xlsx",
] as const
/** Legacy formats the server refuses (#262) and the format to save them in. */
export const LEGACY_OFFICE: Readonly<Record<string, string>> = {
  doc: "docx",
  xls: "xlsx",
  ppt: "pptx",
}
/** What the picker offers: the legacy formats too, so their refusal is said. */
const PICKABLE = [...ALLOWED_EXTENSIONS, ...Object.keys(LEGACY_OFFICE)]
const ACCEPT = PICKABLE.map((ext) => `.${ext}`).join(",")
export const MAX_SIZE = 10 * 1024 * 1024
export const MAX_PER_TASK = 20

/** "512 B", "48 KB", "3.2 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Why the file cannot be sent, checked before the upload; null if it can. */
export function fileProblem(file: File): string | null {
  const extension = file.name.includes(".")
    ? file.name.split(".").pop()!.toLowerCase()
    : ""
  if (Object.hasOwn(LEGACY_OFFICE, extension)) {
    return `"${file.name}" cannot be attached: old .${extension} files can carry macros that cannot be checked, so save it as .${LEGACY_OFFICE[extension]} and attach that.`
  }
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(extension)) {
    return `"${file.name}" cannot be attached: only office documents, PDF, text and images.`
  }
  if (file.size === 0) return `"${file.name}" is empty.`
  if (file.size > MAX_SIZE) {
    return `"${file.name}" is bigger than ${MAX_SIZE / (1024 * 1024)} MB.`
  }
  return null
}

/** The server's own words for a refused file (type, size, count). */
function uploadError(error: unknown): string {
  if (error instanceof ApiError && [409, 413, 422].includes(error.status)) {
    return error.message
  }
  return formErrorFrom(error)
}

/**
 * The task's files in its details: the list, Download and Delete for each,
 * and Attach file. The server checks every file again (type by content,
 * size), so the checks here only spare a useless upload.
 */
export function TaskAttachments({ taskId }: { taskId: number }) {
  const headingId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const attachments = useAttachments(taskId)
  const upload = useUploadAttachment(taskId)
  const remove = useDeleteAttachment(taskId)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState("")
  const [deleting, setDeleting] = useState<Attachment | null>(null)
  const list = attachments.data ?? []
  const full = list.length >= MAX_PER_TASK

  function onPick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // The same file can be picked again after a failure.
    event.target.value = ""
    if (!file) return
    setNotice("")
    const problem = fileProblem(file)
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    upload.mutate(file, {
      onSuccess: (attachment) => setNotice(`Attached "${attachment.filename}"`),
      onError: (e) => setError(uploadError(e)),
    })
  }

  function onDownload(attachment: Attachment) {
    setError(null)
    downloadAttachment(attachment).catch((e: unknown) =>
      setError(
        `Could not download "${attachment.filename}": ${describeError(e)}`
      )
    )
  }

  function onDelete(attachment: Attachment) {
    setError(null)
    setNotice("")
    remove.mutate(attachment.id, {
      onSuccess: () => setNotice(`Deleted "${attachment.filename}"`),
      onError: (e) => setError(formErrorFrom(e)),
    })
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-medium">
          Files
        </h3>
        <input
          ref={inputRef}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          accept={ACCEPT}
          onChange={onPick}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={upload.isPending || full || attachments.isPending}
          focusableWhenDisabled
          onClick={() => inputRef.current?.click()}
        >
          {upload.isPending ? (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          ) : (
            <PaperclipIcon data-icon="inline-start" aria-hidden="true" />
          )}
          Attach file
        </Button>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      {attachments.isPending ? (
        <Skeleton className="h-9 w-full" />
      ) : attachments.isError ? (
        <p className="text-muted-foreground">
          Could not load the files: {describeError(attachments.error)}
        </p>
      ) : list.length === 0 ? (
        <p className="text-muted-foreground">
          No files. Office documents, PDF, text and images up to{" "}
          {MAX_SIZE / (1024 * 1024)} MB.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {list.map((attachment) => (
            <li
              key={attachment.id}
              className="flex items-center gap-2 px-2 py-1.5"
            >
              <FileIcon
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span
                className="min-w-0 flex-1 truncate"
                title={attachment.filename}
              >
                {attachment.filename}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatSize(attachment.size)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Download "${attachment.filename}"`}
                onClick={() => onDownload(attachment)}
              >
                <DownloadIcon aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Delete "${attachment.filename}"`}
                onClick={() => setDeleting(attachment)}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {full && (
        <p className="text-xs text-muted-foreground">
          A task can have at most {MAX_PER_TASK} files.
        </p>
      )}
      <p role="status" className="sr-only">
        {notice}
      </p>
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
      >
        <AlertDialogContent className="touch-targets">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this file?</AlertDialogTitle>
            <AlertDialogDescription>
              “{deleting?.filename}” will be removed from the task for good.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (deleting) onDelete(deleting)
                setDeleting(null)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
