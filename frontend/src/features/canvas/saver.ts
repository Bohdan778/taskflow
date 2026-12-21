/**
 * Saves the editor's changes in the background (spec 6.9): every change is
 * on screen at once, and goes to the server in a batch 500 ms after the
 * last one, one batch at a time. A batch that fails for the network or the
 * server is sent again after 1, 2 and 4 s; after that the editor says
 * "Not saved" and the user can try again.
 *
 * Four answers can be put right here, without the user: a 409
 * task_already_on_canvas (the task was put on this canvas in another tab)
 * and a 404 for a task (it was deleted meanwhile): the cards added here for
 * those tasks are forgotten; and a 422 section_nesting (another tab nested
 * sections meanwhile, so a section move here would make them three deep):
 * the sections' moves are taken back (#218); and a 404 project_not_found
 * (a project deleted while its new section waited to be saved): that
 * section becomes a plain one (#219). Then the rest goes out again.
 *
 * It lives outside React (useCanvasSaver holds one per canvas), so the
 * timers and the request in flight do not depend on renders.
 */
import type { QueryClient } from "@tanstack/react-query"

import {
  canvasKey,
  sendCanvasChanges,
  type CanvasChanges,
  type CanvasChangesResult,
  type CanvasDetail,
} from "@/features/canvas/api"
import {
  applyConnectorResult,
  buildConnectorBatch,
  emptyConnectors,
  settleConnectors,
  type ConnectorOverlay,
} from "@/features/canvas/connectors"
import {
  applyResult,
  buildBatch,
  dropAddedCards,
  dropSectionMoves,
  dropSectionProjects,
  emptyOverlay,
  settle,
  type Overlay,
} from "@/features/canvas/sync"
import { projectOptionsKey, type Project } from "@/features/tasks/api"
import { api, ApiError } from "@/lib/api"

export type SaveStatus = "saved" | "saving" | "error"

export type SaverState = {
  overlay: Overlay
  /** The connectors' unsaved changes (#221). */
  connectors: ConnectorOverlay
  status: SaveStatus
  /** Why the last batch failed, once the editor gave up retrying. */
  error: string | null
}

/** The editor's unsaved changes, before or after an edit (#225). */
export type Edited = Pick<SaverState, "overlay" | "connectors">

export type SaverOptions = {
  canvasId: number
  queryClient: QueryClient
  send?: (id: number, body: CanvasChanges) => Promise<CanvasChangesResult>
  /** Whether a task still exists; for the cards of a 404. */
  taskExists?: (taskId: number) => Promise<boolean>
  /** Said when added cards had to be forgotten. */
  onDropped?: (count: number) => void
  delay?: number
  retryDelays?: readonly number[]
}

/** Answers that sending the same batch again may fix. */
function isTransient(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true // the network
  return error.status >= 500 || error.status === 429 || error.status === 408
}

async function taskStillExists(taskId: number): Promise<boolean> {
  try {
    await api.GET("/api/v1/tasks/{task_id}", {
      params: { path: { task_id: taskId } },
    })
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false
    throw error
  }
}

export class CanvasSaver {
  private state: SaverState = {
    overlay: emptyOverlay,
    connectors: emptyConnectors,
    status: "saved",
    error: null,
  }
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight = false
  private attempt = 0
  /** The editor closed: what is left goes out at once, retries and all. */
  private closing = false
  private readonly options: Required<Omit<SaverOptions, "onDropped">>
  /** Said when added cards had to be forgotten; the editor sets it. */
  private onDropped: ((count: number) => void) | undefined
  /** Said when sections' moves were taken back; the editor sets it. */
  private onUnnested: ((count: number) => void) | undefined
  private onUnprojected: ((count: number) => void) | undefined
  private onLinesDropped: ((count: number) => void) | undefined
  /** Said after every change made in the editor (#225, the history). */
  private onEdit: ((before: Edited, after: Edited) => void) | undefined

  constructor(options: SaverOptions) {
    this.options = {
      send: sendCanvasChanges,
      taskExists: taskStillExists,
      delay: 500,
      retryDelays: [1000, 2000, 4000],
      ...options,
    }
    this.onDropped = options.onDropped
  }

  setOnDropped(listener: ((count: number) => void) | undefined) {
    this.onDropped = listener
  }

  setOnUnnested(listener: ((count: number) => void) | undefined) {
    this.onUnnested = listener
  }

  /**
   * Said when the server did not save new lines because an item at an end
   * was gone (taken off in another tab, #221).
   */
  setOnLinesDropped(listener: ((count: number) => void) | undefined) {
    this.onLinesDropped = listener
  }

  /** Said when new project sections became plain ones (#219). */
  setOnUnprojected(listener: ((count: number) => void) | undefined) {
    this.onUnprojected = listener
  }

  /**
   * Said after each change() and changeConnectors(), with the changes as
   * they were before and after it: the history makes its steps from them.
   * The saver's own fixes after a refusal are not edits and say nothing.
   */
  setOnEdit(listener: ((before: Edited, after: Edited) => void) | undefined) {
    this.onEdit = listener
  }

  /** What the server has: the canvas's items and lines. */
  server(): {
    items: CanvasDetail["items"]
    connectors: CanvasDetail["connectors"]
  } {
    return { items: this.serverItems(), connectors: this.serverConnectors() }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): SaverState => this.state

  private set(next: Partial<SaverState>) {
    this.state = { ...this.state, ...next }
    this.listeners.forEach((listener) => listener())
  }

  private get key() {
    return canvasKey(this.options.canvasId)
  }

  private serverItems() {
    return (
      this.options.queryClient.getQueryData<CanvasDetail>(this.key)?.items ?? []
    )
  }

  private serverConnectors() {
    return (
      this.options.queryClient.getQueryData<CanvasDetail>(this.key)
        ?.connectors ?? []
    )
  }

  private get pending(): boolean {
    return this.state.overlay.size > 0 || this.state.connectors.size > 0
  }

  /** A change made in the editor: on screen now, saved after the delay. */
  change(fn: (overlay: Overlay) => Overlay) {
    const overlay = fn(this.state.overlay)
    if (overlay === this.state.overlay) return
    const before = this.edited()
    this.changed({ overlay })
    this.onEdit?.(before, this.edited())
  }

  /** A change of the lines (#221), saved with the items' changes. */
  changeConnectors(fn: (overlay: ConnectorOverlay) => ConnectorOverlay) {
    const connectors = fn(this.state.connectors)
    if (connectors === this.state.connectors) return
    const before = this.edited()
    this.changed({ connectors })
    this.onEdit?.(before, this.edited())
  }

  private edited(): Edited {
    return { overlay: this.state.overlay, connectors: this.state.connectors }
  }

  private changed(next: Partial<SaverState>) {
    this.attempt = 0
    this.state = { ...this.state, ...next }
    this.set({
      status: this.pending || this.inFlight ? "saving" : "saved",
      error: null,
    })
    this.schedule(this.options.delay)
  }

  /** "Retry" after "Not saved": sends at once, with three retries again. */
  retry() {
    this.attempt = 0
    this.set({ status: "saving", error: null })
    this.schedule(0)
  }

  /** Whether a failed batch waits for its next try. */
  get retrying(): boolean {
    return this.attempt > 0
  }

  /** The editor is open (again: React runs effects twice in dev). */
  start() {
    this.closing = false
  }

  /** Whether something is not saved yet (waiting, in flight or failed). */
  get unsaved(): boolean {
    return this.inFlight || this.pending
  }

  /**
   * Leaving the editor: what waits goes out now, and what changed behind a
   * batch in flight right after it, with the usual retries, until nothing
   * is left. A canvas left at Not saved (the user chose Leave) stays so.
   */
  dispose() {
    this.closing = true
    if (this.state.status === "error") {
      clearTimeout(this.timer)
      return
    }
    if (!this.inFlight && !this.retrying) this.schedule(0)
  }

  private schedule(delay: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), delay)
  }

  private async flush(): Promise<void> {
    if (this.inFlight) return // the batch in flight sends the rest after it
    const items = this.serverItems()
    const batch = buildBatch(items, this.state.overlay)
    // A line goes out once its items are on the server or created in the
    // same batch; one to a card added here that waits waits with it.
    const creating = new Set(
      (batch.body?.items?.create ?? []).map((c) => c.client_id)
    )
    const waiting = new Set(
      [...batch.overlay].flatMap(([clientId, edit]) =>
        (edit.taskId !== undefined || edit.section) && !edit.removed
          ? [clientId]
          : []
      )
    )
    const lines = buildConnectorBatch(
      items,
      this.serverConnectors(),
      this.state.connectors,
      creating,
      waiting
    )
    if (!batch.body && !lines.body) {
      this.set({
        overlay: batch.overlay,
        connectors: lines.overlay,
        status:
          batch.overlay.size > 0 || lines.overlay.size > 0
            ? this.state.status
            : "saved",
      })
      return
    }
    const body: CanvasChanges = {
      ...(batch.body ?? {}),
      ...(lines.body ? { connectors: lines.body } : {}),
    }
    this.inFlight = true
    this.set({
      overlay: batch.overlay,
      connectors: lines.overlay,
      status: "saving",
      error: null,
    })
    const { queryClient } = this.options
    try {
      const result = await this.options.send(this.options.canvasId, body)
      // A reload that set out before the batch was saved would bring the
      // old items back over the saved ones, so it is cancelled. It may have
      // been asked for a reason of its own (a task changed or was deleted
      // meanwhile), so it runs again once the saved items are in.
      const reloading = queryClient.isFetching({ queryKey: this.key }) > 0
      void queryClient.cancelQueries({ queryKey: this.key })
      queryClient.setQueryData<CanvasDetail>(this.key, (detail) => {
        if (!detail) return detail
        const saved = applyResult(detail.items, body, result)
        return {
          ...detail,
          items: saved,
          connectors: applyConnectorResult(
            detail.connectors,
            saved,
            body,
            result
          ),
        }
      })
      const dropped = result.dropped_connectors?.length ?? 0
      // A dropped line's item is gone on the server: the reload shows it.
      if (reloading || dropped > 0) {
        void queryClient.refetchQueries({ queryKey: this.key, exact: true })
      }
      if (dropped > 0) this.onLinesDropped?.(dropped)
      this.inFlight = false
      this.attempt = 0
      const overlay = settle(this.state.overlay, batch.covers)
      const connectors = settleConnectors(this.state.connectors, lines.covers)
      const left = overlay.size > 0 || connectors.size > 0
      this.set({ overlay, connectors, status: left ? "saving" : "saved" })
      if (left) {
        this.schedule(this.closing ? 0 : this.options.delay)
      }
    } catch (error) {
      this.inFlight = false
      await this.failed(error)
    }
  }

  private async failed(error: unknown) {
    if (isTransient(error)) {
      const wait = this.options.retryDelays[this.attempt]
      if (wait !== undefined) {
        this.attempt += 1
        this.schedule(wait)
        return
      }
      this.giveUp(error)
      return
    }
    if (
      error instanceof ApiError &&
      error.status === 422 &&
      error.code === "section_nesting"
    ) {
      try {
        if (await this.unnest()) {
          this.schedule(0)
          return
        }
      } catch (reloadError) {
        this.giveUp(reloadError)
        return
      }
    }
    if (
      error instanceof ApiError &&
      error.status === 404 &&
      error.code === "project_not_found"
    ) {
      try {
        if (await this.unproject()) {
          this.schedule(0)
          return
        }
      } catch (reloadError) {
        this.giveUp(reloadError)
        return
      }
      this.giveUp(error)
      return
    }
    if (
      error instanceof ApiError &&
      ((error.status === 409 && error.code === "task_already_on_canvas") ||
        error.status === 404)
    ) {
      try {
        if (await this.dropConflicts(error)) {
          this.schedule(0)
          return
        }
      } catch (reloadError) {
        this.giveUp(reloadError)
        return
      }
    }
    this.giveUp(error)
  }

  /**
   * Forgets the added cards that made the batch fail. True if any went, so
   * the rest can go out again.
   */
  private async dropConflicts(error: ApiError): Promise<boolean> {
    const { queryClient } = this.options
    await queryClient.refetchQueries({ queryKey: this.key, exact: true })
    const items = this.serverItems()
    const added = [...this.state.overlay.values()].flatMap((edit) =>
      edit.taskId === undefined ? [] : [edit.taskId]
    )
    let taskIds: Set<number>
    if (error.status === 409) {
      taskIds = new Set(items.flatMap((item) => item.task_id ?? []))
    } else {
      const gone = await Promise.all(
        added.map(async (id) =>
          (await this.options.taskExists(id)) ? [] : [id]
        )
      )
      taskIds = new Set(gone.flat())
    }
    const { overlay, dropped } = dropAddedCards(
      this.state.overlay,
      items,
      taskIds
    )
    if (dropped === 0) return false
    this.set({ overlay })
    this.onDropped?.(dropped)
    return true
  }

  /**
   * Takes back the sections' moves after a nesting refusal, with the canvas
   * reloaded so they show where the server has them. True if any went, so
   * the rest can go out again; a second refusal then gives up.
   */
  private async unnest(): Promise<boolean> {
    const { queryClient } = this.options
    await queryClient.refetchQueries({ queryKey: this.key, exact: true })
    const { overlay, dropped } = dropSectionMoves(
      this.serverItems(),
      this.state.overlay
    )
    if (dropped === 0) return false
    this.set({ overlay })
    this.onUnnested?.(dropped)
    return true
  }

  /**
   * Makes the new project sections plain ones after their project was
   * deleted. True if any changed, so the rest can go out again.
   */
  private async unproject(): Promise<boolean> {
    const { queryClient } = this.options
    await queryClient.refetchQueries({ queryKey: this.key, exact: true })
    // The 404 does not say which project: the list says which still exist.
    await queryClient.refetchQueries({
      queryKey: projectOptionsKey,
      exact: true,
    })
    const projects = queryClient.getQueryData<Project[]>(projectOptionsKey)
    const { overlay, dropped } = dropSectionProjects(
      this.serverItems(),
      this.state.overlay,
      projects ? new Set(projects.map((p) => p.id)) : undefined
    )
    if (dropped === 0) return false
    this.set({ overlay })
    this.onUnprojected?.(dropped)
    return true
  }

  private giveUp(error: unknown) {
    const message =
      error instanceof ApiError && error.status < 500
        ? error.message
        : "Could not reach the server."
    this.set({ status: "error", error: message })
  }
}
