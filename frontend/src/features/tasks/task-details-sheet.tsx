import { Dialog } from "@base-ui/react/dialog"
import { format } from "date-fns/format"
import { TZDate } from "@date-fns/tz"
import { CircleCheckIcon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react"
import { AnimatePresence, motion, MotionConfig } from "motion/react"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react"
import { useLocation, useNavigate } from "react-router"
import { useQueryClient } from "@tanstack/react-query"

import { PageTitle } from "@/app/document-title"
import { useShownQuery } from "@/components/query-state"
import { useRetryStatus } from "@/components/states"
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
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { formErrorFrom } from "@/features/auth/validation"
import {
  forgetTask,
  useDeleteTask,
  useSetTaskStatus,
  useTask,
  useUpdateTask,
  type Project,
} from "@/features/tasks/api"
import { PRIORITIES, type Task } from "@/features/tasks/board"
import { TaskAttachments } from "@/features/tasks/task-attachments"
import { PriorityBadge, taskLinkAttribute } from "@/features/tasks/task-card"
import {
  isOpenedFromPage,
  TASKS_PAGE,
  taskDetailsPath,
} from "@/features/tasks/task-details-route"
import {
  changes,
  formatDuration,
  formValues,
  PRIORITY_LABELS,
  STATUS_LABELS,
  validate,
  type FormErrors,
  type FormValues,
} from "@/features/tasks/task-form"
import { ApiError } from "@/lib/api"
import { bodyFieldError, describeError } from "@/lib/api/errors"
import { parseRouteId } from "@/lib/route-id"
import { EnsureSharedBlocker, useSharedBlocker } from "@/lib/shared-blocker"

// The window grows in from the middle of the screen and fades its backdrop;
// leaving is a little quicker than arriving. MotionConfig turns both off for
// a user who asked the system for reduced motion.
const ENTER = {
  type: "tween",
  ease: [0.32, 0.72, 0, 1],
  duration: 0.28,
} as const
const EXIT = { type: "tween", ease: "easeIn", duration: 0.18 } as const

type TaskDetailsSheetProps = {
  /** The :taskId of the route; undefined when no task is open. */
  taskId: string | undefined
  tz: string
  projects: Project[] | undefined
  /**
   * The page under the details, where closing them goes: the Tasks page
   * unless said otherwise. The details are at taskDetailsPath(page, id).
   */
  page?: string
}

/**
 * A task's details and editing (spec 4.3.2), in a window in the middle of
 * the screen over a page at `<page>/tasks/:taskId` (the Tasks page's own
 * /tasks/:taskId; full screen on a phone). Closing goes back to the page it
 * came from (its view and filters are in the URL's search), asking first if
 * edits are unsaved.
 *
 * Focus comes back to what opened the details only if the router takes the
 * page and its details for one page: the page's route and its
 * `tasks/:taskId` route share a `handle.page` (RouteHandle in
 * document-title.tsx), or are one route ending in `tasks/:taskId?`.
 * Otherwise FocusMainOnNavigate moves focus to the page on every open and
 * close. That `page` is a name; the prop `page` here is a pathname.
 */
export function TaskDetailsSheet({
  taskId,
  tz,
  projects,
  page = TASKS_PAGE,
}: TaskDetailsSheetProps) {
  const navigate = useNavigate()
  const location = useLocation()
  // Outlives the panel: "Deleted …" is said once the panel has closed.
  const [announcement, setAnnouncement] = useState("")
  const open = taskId !== undefined
  const id = parseRouteId(taskId)
  // Read by focusAfterClose in a microtask, after the commit that ran Base
  // UI's cleanup. On a real close that cleanup comes in a later commit than
  // the one that closed the panel (open is not a dependency of Base UI's
  // effect); if they ever share one, this layout effect still runs before
  // the microtask.
  const openRef = useRef(open)
  useLayoutEffect(() => {
    openRef.current = open
  }, [open])

  function close() {
    // Opened from the page: going back keeps the history as it was, so
    // Back after closing does not reopen the task.
    if (isOpenedFromPage(location.state)) {
      void navigate(-1)
    } else {
      void navigate(
        { pathname: page, search: location.search },
        { replace: true }
      )
    }
  }

  return (
    <EnsureSharedBlocker>
      <MotionConfig reducedMotion="user">
        <Dialog.Root
          open={open}
          onOpenChange={(next) => {
            if (!next) close()
          }}
        >
          <AnimatePresence>
            {open && (
              <Dialog.Portal keepMounted>
                <Dialog.Backdrop
                  className="fixed inset-0 z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs"
                  render={
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1, transition: ENTER }}
                      exit={{ opacity: 0, transition: EXIT }}
                    />
                  }
                />
                <Dialog.Popup
                  finalFocus={() => focusAfterClose(id, openRef)}
                  // Centred with inset-0 and m-auto, not a translate: motion
                  // owns the transform for the scale. On a phone held
                  // sideways it takes the whole height and scrolls whole:
                  // the header and footer would leave the form a slit (#416).
                  className="fixed inset-0 z-50 m-auto flex h-full touch-targets w-full flex-col bg-popover text-sm text-popover-foreground shadow-lg outline-none sm:h-fit sm:max-h-[calc(100dvh-4rem)] sm:w-[calc(100%-4rem)] sm:max-w-2xl sm:rounded-xl sm:ring-1 sm:ring-foreground/10 phone-sideways:h-full phone-sideways:max-h-none phone-sideways:overflow-y-auto"
                  render={
                    <motion.div
                      initial={{ opacity: 0, scale: 0.96 }}
                      animate={{ opacity: 1, scale: 1, transition: ENTER }}
                      exit={{ opacity: 0, scale: 0.96, transition: EXIT }}
                    />
                  }
                >
                  {id === null ? (
                    <NotFound page={page} onClose={close} />
                  ) : (
                    <TaskDetails
                      id={id}
                      page={page}
                      tz={tz}
                      projects={projects}
                      onClose={close}
                      onDeleted={(task) => {
                        setAnnouncement(`Deleted “${task.title}”`)
                        close()
                      }}
                    />
                  )}
                </Dialog.Popup>
              </Dialog.Portal>
            )}
          </AnimatePresence>
        </Dialog.Root>
        {/* In the page from the start: a live region added with its text
          would not be read. Its text comes while the dialogs are still
          open, and Base UI hides everything outside them from screen
          readers but [aria-live] elements: role="status" alone is not
          enough. */}
        <p
          id="task-details-announcement"
          role="status"
          aria-live="polite"
          className="sr-only"
        >
          {announcement}
        </p>
      </MotionConfig>
    </EnsureSharedBlocker>
  )
}

/**
 * Where focus goes when the panel closes: back to the task's link on the
 * page (it may have moved to another column or been re-rendered meanwhile).
 * If the link is gone, say filtered out after a save, focus goes to the page
 * itself, as after a navigation. Base UI would move it to the first tabbable
 * element inside the page instead (#main-content is not tabbable), so the
 * panel focuses the page itself and tells Base UI to leave focus alone.
 *
 * Base UI also asks this when its return-focus effect re-runs while the
 * panel stays open (a dependency changed), and then cancels its own return
 * (pendingReturnFocusRef in FloatingFocusManager). So the page gets focus
 * only if the panel is really closed: on every close that stays on the
 * page under the panel the route has changed by then, so open is false.
 * Leaving the page with the panel open skips it; FocusMainOnNavigate
 * focuses the new page then.
 *
 * Base UI also skips its return after a press outside the panel where the
 * browser lacks focus({ preventScroll }), to avoid scrolling to a far-off
 * trigger. The page still gets focus then, on purpose: the panel did close,
 * #main-content is already in view, and focus would otherwise be left on
 * the body.
 */
function focusAfterClose(
  id: number | null,
  openRef: RefObject<boolean>
): HTMLElement | false {
  const link = document.querySelector<HTMLElement>(
    `[${taskLinkAttribute}="${id}"]`
  )
  // A card far out on the canvas hides its buttons until it has the focus
  // in it (#371): the card itself takes the focus then, drawn whole.
  if (link && link.checkVisibility?.({ visibilityProperty: true }) === false) {
    return link.closest<HTMLElement>("[tabindex]:not([tabindex='-1'])") ?? link
  }
  if (link) return link
  // Base UI returns focus in a microtask too, once the popup is gone.
  queueMicrotask(() => {
    if (!openRef.current) {
      document.getElementById("main-content")?.focus({ preventScroll: true })
    }
  })
  return false
}

function CloseButton() {
  return (
    <Dialog.Close
      render={
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close"
          className="shrink-0 max-md:size-11"
        />
      }
    >
      <XIcon aria-hidden="true" />
    </Dialog.Close>
  )
}

function NotFound({ page, onClose }: { page: string; onClose(): void }) {
  return (
    <div className="flex flex-1 flex-col gap-4 p-4">
      <div className="flex items-start justify-between gap-2">
        <Dialog.Title className="text-lg font-semibold">
          Task not found
        </Dialog.Title>
        <CloseButton />
      </div>
      <Dialog.Description className="text-muted-foreground">
        It may have been deleted, or the link is wrong.
      </Dialog.Description>
      <Button className="self-start" onClick={onClose}>
        {page === TASKS_PAGE ? "Back to tasks" : "Back"}
      </Button>
    </div>
  )
}

type TaskDetailsProps = {
  id: number
  /** The page under the details, as TaskDetailsSheet's. */
  page: string
  tz: string
  projects: Project[] | undefined
  onClose(): void
  /** After the task is deleted: closes the panel. */
  onDeleted(task: Task): void
}

/**
 * The task's form, or its loading or error state. The board's copy of the
 * task stands in while it first loads; once its load has failed, the error
 * stays through Try again, with the button waiting and keeping focus, until
 * the task itself comes (#154). While the failed query stays cached, opening
 * the task again shows the skeleton, not the board's copy, for the same
 * reason: an editable copy that the error may then replace would drop edits.
 */
function TaskDetails({
  id,
  page,
  tz,
  projects,
  onClose,
  onDeleted,
}: TaskDetailsProps) {
  const query = useTask(id)
  const { data, showsError, error, fetching } = useShownQuery(query)

  if (data) {
    return (
      <TaskForm
        key={id}
        task={data}
        page={page}
        tz={tz}
        projects={projects}
        onDeleted={onDeleted}
      />
    )
  }
  if (error instanceof ApiError && error.status === 404) {
    return <NotFound page={page} onClose={onClose} />
  }
  if (showsError) {
    return (
      <LoadError
        error={error}
        retrying={fetching}
        onRetry={() => void query.refetch()}
      />
    )
  }
  return (
    <div className="flex flex-1 flex-col gap-4 p-4" aria-busy="true">
      <div className="flex items-start justify-between gap-2">
        <Dialog.Title className="sr-only">Loading task</Dialog.Title>
        <Skeleton className="h-7 w-2/3" />
        <CloseButton />
      </div>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  )
}

/**
 * The task's load failed, with Try again; it waits while the retry runs
 * (aria-disabled, so focus stays on it), and a status says how it went.
 */
function LoadError({
  error,
  retrying,
  onRetry,
}: {
  error: unknown
  retrying: boolean
  onRetry(): void
}) {
  const retryStatus = useRetryStatus(retrying, error)
  return (
    <>
      <div className="flex flex-1 flex-col gap-4 p-4" role="alert">
        <div className="flex items-start justify-between gap-2">
          <Dialog.Title className="text-lg font-semibold">
            Could not load the task
          </Dialog.Title>
          <CloseButton />
        </div>
        <Dialog.Description className="text-muted-foreground">
          {describeError(error)}
        </Dialog.Description>
        <Button
          className="self-start"
          disabled={retrying}
          focusableWhenDisabled
          onClick={onRetry}
        >
          {retrying && <Spinner data-icon="inline-start" aria-hidden="true" />}
          Try again
        </Button>
      </div>
      <p role="status" className="sr-only">
        {retryStatus}
      </p>
    </>
  )
}

/** "10 Dec 2026, 10:00" in tz. */
function dateTime(at: string, tz: string): string {
  return format(new TZDate(at, tz), "d MMM yyyy, HH:mm")
}

type FieldName = keyof FormErrors

/** Where the server's refusal of a save belongs: a field, or the whole form. */
function refusalOf(
  error: unknown
): { field: FieldName; message: string } | null {
  if (!(error instanceof ApiError)) return null
  const description = bodyFieldError(error, "description")
  if (error.status === 422 && description) {
    return { field: "description", message: description }
  }
  if (error.status === 422 && error.message.includes("start_at")) {
    return {
      field: "due",
      message: "The deadline is before the task's start. Pick a later one.",
    }
  }
  if (error.status === 409 && error.message === "Project is archived") {
    return {
      field: "project",
      message: "This project is archived. Pick another.",
    }
  }
  if (error.status === 404 && error.message === "Project not found") {
    return {
      field: "project",
      message: "This project no longer exists. Pick another.",
    }
  }
  return null
}

type TaskFormProps = {
  task: Task
  /** The page under the details, as TaskDetailsSheet's. */
  page: string
  tz: string
  projects: Project[] | undefined
  onDeleted(task: Task): void
}

/**
 * The task's fields as a form. Only the fields the user edits are held
 * here, over the task as the server last sent it: a reload shows other
 * changes, and saving sends only what differs (changes()).
 */
function TaskForm({ task, page, tz, projects, onDeleted }: TaskFormProps) {
  const [edits, setEdits] = useState<Partial<FormValues>>({})
  const [errors, setErrors] = useState<FormErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState("")
  const update = useUpdateTask(task.id)
  const setStatus = useSetTaskStatus(task.id)
  const remove = useDeleteTask(task.id)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  // Set once the task is deleted: closing then drops the unsaved edits
  // without asking, as there is nothing left to save them to.
  const deleted = useRef(false)
  const queryClient = useQueryClient()
  const titleRef = useRef<HTMLInputElement>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const dueRef = useRef<HTMLInputElement>(null)
  const estimateRef = useRef<HTMLInputElement>(null)
  const projectRef = useRef<HTMLSelectElement>(null)

  const base = formValues(task, tz)
  const values: FormValues = { ...base, ...edits }
  const dirty = (Object.keys(edits) as (keyof FormValues)[]).some(
    (name) => edits[name] !== base[name]
  )
  const done = task.status === "done"

  // Guards the task's address under the page it is open over: once the
  // panel has closed, the edits are no longer guarded, even while the
  // panel is still on its way out. Through the page's shared blocker: the
  // canvas guards its own changes on the same route (spec 6.9).
  const blocker = useSharedBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      !deleted.current &&
      currentLocation.pathname === taskDetailsPath(page, task.id) &&
      nextLocation.pathname !== currentLocation.pathname
  )

  // Once the deleted task's panel is gone, its queries go too.
  useEffect(() => {
    const id = task.id
    return () => {
      if (deleted.current) forgetTask(queryClient, id)
    }
  }, [queryClient, task.id])

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      if (!deleted.current) event.preventDefault()
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])

  function set<K extends keyof FormValues>(name: K, value: FormValues[K]) {
    setEdits((current) => ({ ...current, [name]: value }))
    setNotice("")
    const field = name === "projectId" ? "project" : name
    if (field in errors) {
      setErrors((current) => ({ ...current, [field]: undefined }))
    }
  }

  function focusField(field: FieldName) {
    const refs = {
      title: titleRef,
      description: descriptionRef,
      due: dueRef,
      estimate: estimateRef,
      project: projectRef,
    }
    refs[field].current?.focus()
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    // Enter in a field submits even while Save is aria-disabled.
    if (update.isPending) return
    setFormError(null)
    setNotice("")
    const found = validate(values, tz)
    setErrors(found)
    const first = (["title", "description", "due", "estimate"] as const).find(
      (n) => found[n]
    )
    if (first) {
      focusField(first)
      return
    }
    const body = changes(task, values, base, tz)
    if (Object.keys(body).length === 0) {
      setEdits({})
      return
    }
    // The fields stay editable while the save runs: an edit made meanwhile
    // differs from what was sent, and stays to be saved next.
    const sent = values
    update.mutate(body, {
      onSuccess() {
        setEdits((current) =>
          Object.fromEntries(
            Object.entries(current).filter(
              ([name, value]) => value !== sent[name as keyof FormValues]
            )
          )
        )
        setNotice("Changes saved")
      },
      onError(error) {
        const refusal = refusalOf(error)
        if (refusal) {
          setErrors({ [refusal.field]: refusal.message })
          focusField(refusal.field)
        } else if (error instanceof ApiError && error.status === 404) {
          setFormError("This task no longer exists.")
        } else {
          setFormError(formErrorFrom(error))
        }
      },
    })
  }

  function toggleDone() {
    setFormError(null)
    setNotice("")
    setStatus.mutate(done ? "todo" : "done", {
      onSuccess() {
        // The status the user picked in the form gives way to this one.
        setEdits((current) => {
          const rest = { ...current }
          delete rest.status
          return rest
        })
        setNotice(done ? "Marked as not done" : "Marked as done")
      },
      onError(error) {
        setFormError(formErrorFrom(error))
      },
    })
  }

  // A save or status change on its way would put the task back into the
  // cache once it answers, after the delete: the delete waits for it.
  const deleteWaits =
    remove.isPending || update.isPending || setStatus.isPending

  function confirmDelete() {
    // A press while the delete or a save runs sends nothing.
    if (deleteWaits) return
    setDeleteError(null)
    remove.mutate(undefined, {
      onSuccess() {
        deleted.current = true
        setConfirmingDelete(false)
        onDeleted(task)
      },
      onError(error) {
        setDeleteError(formErrorFrom(error))
      },
    })
  }

  const activeProjects = (projects ?? []).filter(
    (project) => project.status !== "archived"
  )
  // The task's own project, as saved: it stays on offer whatever is picked.
  const taskProject = projects?.find(
    (project) => String(project.id) === base.projectId
  )
  const minutes = Number(values.estimate)
  // A duration shows only for a whole number of minutes: the estimate
  // points at it only then.
  const showDuration = Number.isInteger(minutes) && minutes > 0
  const describedBy = (field: FieldName, extra?: string) =>
    [errors[field] && `task-${field}-error`, extra].filter(Boolean).join(" ") ||
    undefined

  return (
    <>
      <PageTitle title={task.title} />
      <header className="flex flex-col gap-3 border-b p-4">
        <div className="flex items-start gap-2">
          <Dialog.Title className="min-w-0 flex-1 text-lg leading-snug font-semibold wrap-break-word">
            {task.title}
          </Dialog.Title>
          <CloseButton />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={done ? "outline" : "default"}
            disabled={setStatus.isPending}
            focusableWhenDisabled
            onClick={toggleDone}
          >
            {setStatus.isPending ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : done ? (
              <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
            ) : (
              <CircleCheckIcon data-icon="inline-start" aria-hidden="true" />
            )}
            {done ? "Mark as not done" : "Mark as done"}
          </Button>
          <Dialog.Description className="flex items-center gap-2 text-muted-foreground">
            <span>{STATUS_LABELS[task.status]}</span>
            <PriorityBadge priority={task.priority} />
          </Dialog.Description>
        </div>
      </header>
      <form
        id="task-details-form"
        onSubmit={onSubmit}
        noValidate
        className="min-h-0 flex-1 overflow-y-auto p-4 phone-sideways:flex-none phone-sideways:overflow-visible"
      >
        <FieldGroup>
          {formError && (
            <Alert variant="destructive">
              <AlertTitle>{formError}</AlertTitle>
            </Alert>
          )}
          <Field data-invalid={!!errors.title || undefined}>
            <FieldLabel htmlFor="task-title">Title</FieldLabel>
            <Input
              id="task-title"
              ref={titleRef}
              value={values.title}
              aria-invalid={!!errors.title || undefined}
              aria-describedby={describedBy("title")}
              onChange={(e) => set("title", e.target.value)}
            />
            <FieldError id="task-title-error">{errors.title}</FieldError>
          </Field>
          <Field data-invalid={!!errors.description || undefined}>
            <FieldLabel htmlFor="task-description">Description</FieldLabel>
            <Textarea
              id="task-description"
              // Grows with the text up to 16rem, then scrolls: a long description
              // would push the save button off the screen (#253).
              className="max-h-64"
              ref={descriptionRef}
              rows={4}
              value={values.description}
              aria-invalid={!!errors.description || undefined}
              aria-describedby={describedBy("description")}
              onChange={(e) => set("description", e.target.value)}
            />
            <FieldError id="task-description-error">
              {errors.description}
            </FieldError>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="task-status">Status</FieldLabel>
              <NativeSelect
                id="task-status"
                className="w-full"
                value={values.status}
                onChange={(e) =>
                  set("status", e.target.value as FormValues["status"])
                }
              >
                {Object.entries(STATUS_LABELS).map(([status, label]) => (
                  <NativeSelectOption key={status} value={status}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="task-priority">Priority</FieldLabel>
              <NativeSelect
                id="task-priority"
                className="w-full"
                value={values.priority}
                onChange={(e) => set("priority", e.target.value)}
              >
                {PRIORITIES.map((priority) => (
                  <NativeSelectOption key={priority} value={String(priority)}>
                    P{priority} · {PRIORITY_LABELS[priority]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <Field data-invalid={!!errors.due || undefined}>
            <FieldLabel htmlFor="task-due">Deadline</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="task-due"
                type="datetime-local"
                ref={dueRef}
                value={values.due}
                aria-invalid={!!errors.due || undefined}
                aria-describedby={describedBy("due", "task-due-zone")}
                onChange={(e) => set("due", e.target.value)}
              />
              {values.due && (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Clear deadline"
                  onClick={() => set("due", "")}
                >
                  Clear
                </Button>
              )}
            </div>
            <FieldDescription id="task-due-zone">
              Times in {tz}
            </FieldDescription>
            <FieldError id="task-due-error">{errors.due}</FieldError>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={!!errors.project || undefined}>
              <FieldLabel htmlFor="task-project">Project</FieldLabel>
              <NativeSelect
                id="task-project"
                className="w-full"
                ref={projectRef}
                value={values.projectId}
                disabled={projects === undefined}
                aria-invalid={!!errors.project || undefined}
                aria-describedby={describedBy("project")}
                onChange={(e) => set("projectId", e.target.value)}
              >
                <NativeSelectOption value="">No project</NativeSelectOption>
                {activeProjects.map((project) => (
                  <NativeSelectOption
                    key={project.id}
                    value={String(project.id)}
                  >
                    {project.name}
                  </NativeSelectOption>
                ))}
                {/* An archived project only while the task is in it. */}
                {taskProject?.status === "archived" && (
                  <NativeSelectOption value={base.projectId}>
                    {taskProject.name} (archived)
                  </NativeSelectOption>
                )}
                {base.projectId && projects && !taskProject && (
                  <NativeSelectOption value={base.projectId}>
                    Project #{base.projectId}
                  </NativeSelectOption>
                )}
              </NativeSelect>
              <FieldError id="task-project-error">{errors.project}</FieldError>
            </Field>
            <Field data-invalid={!!errors.estimate || undefined}>
              <FieldLabel htmlFor="task-estimate">
                Estimate (minutes)
              </FieldLabel>
              <Input
                id="task-estimate"
                inputMode="numeric"
                ref={estimateRef}
                value={values.estimate}
                aria-invalid={!!errors.estimate || undefined}
                aria-describedby={describedBy(
                  "estimate",
                  showDuration ? "task-estimate-text" : undefined
                )}
                onChange={(e) => set("estimate", e.target.value)}
              />
              {showDuration && (
                <FieldDescription id="task-estimate-text">
                  {formatDuration(minutes)}
                </FieldDescription>
              )}
              <FieldError id="task-estimate-error">
                {errors.estimate}
              </FieldError>
            </Field>
          </div>
          <TaskAttachments taskId={task.id} />
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <dt>Created</dt>
            <dd>{dateTime(task.created_at, tz)}</dd>
            {task.completed_at && (
              <>
                <dt>Completed</dt>
                <dd>{dateTime(task.completed_at, tz)}</dd>
              </>
            )}
          </dl>
        </FieldGroup>
      </form>
      <footer className="flex items-center justify-end gap-3 border-t p-4">
        <Button
          type="button"
          variant="destructive"
          onClick={() => {
            setDeleteError(null)
            setConfirmingDelete(true)
          }}
        >
          <Trash2Icon data-icon="inline-start" aria-hidden="true" />
          {/* Only the icon on a phone: the row also holds the status line
              and Save changes. The words stay its accessible name. */}
          <span className="max-sm:sr-only">Delete task</span>
        </Button>
        <p role="status" className="mr-auto text-muted-foreground">
          {notice}
        </p>
        <Button
          type="submit"
          form="task-details-form"
          disabled={!dirty || update.isPending}
          // It stays disabled after a save, as nothing is left to save; with
          // aria-disabled instead, keyboard focus stays on it.
          focusableWhenDisabled
        >
          {update.isPending && (
            <Spinner data-icon="inline-start" aria-hidden="true" />
          )}
          Save changes
        </Button>
      </footer>
      <AlertDialog
        open={confirmingDelete}
        onOpenChange={(next) => {
          if (!next && !remove.isPending) setConfirmingDelete(false)
        }}
      >
        <AlertDialogContent className="touch-targets">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{task.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The task and its attached files are deleted for good. Calendar
              events linked to it stay, without the task.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <Alert variant="destructive">
              <AlertTitle>{deleteError}</AlertTitle>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>
              Keep task
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              // aria-disabled while it waits: focus stays on it.
              disabled={deleteWaits}
              focusableWhenDisabled
              onClick={confirmDelete}
            >
              {remove.isPending && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              Delete task
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={blocker.state === "blocked"}
        onOpenChange={(next) => {
          if (!next && blocker.state === "blocked") blocker.reset()
        }}
      >
        <AlertDialogContent className="touch-targets">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your edits to “{task.title}” are not saved yet.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => blocker.state === "blocked" && blocker.proceed()}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
