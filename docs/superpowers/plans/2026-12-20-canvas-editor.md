# Canvas editor with task cards (#217) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** stage A3 of [docs/canvas/plan.md](../../canvas/plan.md): the editor at `/canvas/:canvasId` (and `/canvas/:canvasId/tasks/:taskId` with a task's details over it). React Flow with a dot grid, pan and zoom 10–400 %, zoom buttons, Fit to screen, a minimap and the view kept per canvas in localStorage; task cards as in mockup 04 with a Done toggle; the Tasks side panel (search, filters, Add to canvas, drag); move, width, multi-select, Remove from canvas; saving in batches 500 ms after the last change with Saved / Saving… / Not saved, three retries and one `useBlocker` shared with the task details. Query key `["tasks", "canvas", id]`.

**Architecture** (`frontend/src/features/canvas/`):

- `sync.ts` (pure): the server's items (the canvas query) plus an overlay of unsaved changes, one entry per card by `client_id` with a version. `cardsOf(items, overlay)` is what the editor draws, so a reload never moves a card back (spec 10). `buildBatch` makes one `changes` body (deletes, creates, updates) and remembers each entry's version; `settle` drops only entries not changed since; `applyResult` puts the answer into the cached items. An added card whose answer was lost and that is then removed goes out as the add again first (the server repeats it by `client_id`), then the delete.
- `saver.ts`: `CanvasSaver`, outside React: 500 ms debounce, one batch in flight, retries after 1/2/4 s for the network and 5xx, then `error` until Retry. 409 `task_already_on_canvas` and 404 (a task deleted meanwhile) drop the added cards of those tasks and send the rest. On close, what waits goes out at once.
- `viewport.ts`: `readViewport`/`storeViewport` under `taskflow.canvas-viewport.<id>`, zoom clamped to 10–400 %.
- `panel.ts` + `tasks-panel.tsx`: `panelTasks(tasks, onCanvas, filters)` (words of the title, project incl. "No project", status with "Open" by default); the panel with `+` per task and HTML5 drag (`TASK_DRAG_TYPE`).
- `placement.ts`: `freeSpot` puts an added card in the middle of the view or the nearest free grid cell around it.
- `task-node.tsx`: the card. **Decision (point left open in #342):** a card of its own, not the board's `TaskCard`. On the board the title is a link, the column shows the status and a handle drags the card; here React Flow drags the whole card, a click selects it and double click / Enter / the expand button open the details, and the card must show the status (with the Done toggle) and the Archived state. Shared parts: `PriorityBadge`, `ProjectLabel`, `isOverdue`, `shortDate`, `taskLinkAttribute` (focus returns to the expand button).
- `canvas-editor-page.tsx`: controlled React Flow nodes derived from the cards, with local state for measured sizes, selection and the live place during a drag or resize; the end result goes to the saver.
- `lib/shared-blocker.tsx`: `SharedBlockerProvider` owns the one `useBlocker`; `useSharedBlocker(guard)` registers a guard; `EnsureSharedBlocker` gives the task details one where the page has none (Tasks), so `TaskDetailsSheet` works unchanged elsewhere.
- Routes: `/canvas/:canvasId` (lazy) with a child `tasks/:taskId` without an element, so the editor stays mounted; both with `handle.page = "canvas-editor"`. The list's canvas name links to the editor.

**Tech Stack:** React 19, React Router 8, TanStack Query 5, `@xyflow/react` 12.12.1 (new, MIT), Vitest + Testing Library, Playwright (Chromium) for the browser check.

## Global Constraints

- The task data changes only through the existing `/tasks` endpoints (Done toggle: `PATCH /tasks/{id}/status`).
- The main chunk does not grow: React Flow lives in the editor's lazy chunk.
- Logic in pure functions for Vitest; node dragging is checked in a real browser (spike-213 5).

## Review Focus

1. The overlay and versions in `sync.ts`: nothing lost when a card changes while its batch is out, nothing duplicated after a lost answer.
2. The shared blocker: canvas "Not saved" blocks only leaving the canvas; details edits block closing the details.
3. A reload (focus, a task changed elsewhere) during unsaved changes.

---

### Task 1: Saving in batches

**Files:** `features/canvas/sync.ts`, `saver.ts`, `viewport.ts`, their tests; `@xyflow/react` in package.json.

- [x] Tests: overlay over reloaded data, the batch's three lists, a card added and removed before it went out, the lost-answer case, settle with a move in flight, applyResult; saver: one batch per burst after 500 ms, one at a time, three retries then Not saved and Retry, no retry for a 422, 409 and 404 put right, flush on close; viewport per canvas, unreadable values, zoom clamp.
- [x] Implement, see them pass.

### Task 2: Shared blocker

**Files:** `lib/shared-blocker.tsx`; `features/tasks/task-details-sheet.tsx` uses it.

- [x] The existing task details tests pass unchanged (176); the editor's tests cover both guards.

### Task 3: Editor, card, panel, routes

**Files:** `canvas-editor-page.tsx`, `task-node.tsx`, `tasks-panel.tsx`, `panel.ts`, `placement.ts`, `canvas-editor.css`, `src/test/react-flow.ts` (from the spike), `src/test/canvas.ts` (`stubCanvasEditor`), `app/routes.tsx`, `canvas-card.tsx`.

- [x] Page tests: cards with status, project, priority; panel lists open tasks not on the canvas; Add to canvas saves a create 500 ms later; HTML5 drop; Done toggle; Remove from canvas saves a delete; details open over the canvas and close back to it; details by address; Not saved after a 422, details open and close freely, leaving asks (Stay / Leave); unsaved details edits ask before closing; a deleted task's card goes on reload; the saved view; Canvas not found.
- [x] Whole frontend suite, `tsc -b`, eslint, prettier, build, `check:chunks`.

### Task 4: Browser check, README

- [x] Chromium (Playwright 1.63 image) on `vite preview` with an in-memory stubbed API: 3 tasks by `+`, 1 by drag; a card dragged with the mouse and saved; width changed by the handle; reload keeps every card in place; status changed and task deleted elsewhere show after a reload; Done from the card; details by double click and back; light and dark screenshots; no console errors. Found and fixed: the width control was clipped by the card and dragged the card instead; cards added by `+` stacked on each other.
- [x] README "Canvas": the editor.
