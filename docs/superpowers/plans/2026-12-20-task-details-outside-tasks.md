# Task details outside /tasks (#214) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `TaskDetailsSheet` opens over any page at `<page>/tasks/:taskId` (Canvas will use `/canvas/:canvasId/tasks/:taskId`), closes back to that page and returns focus to what opened it. The Tasks page keeps `/tasks/:taskId` and behaves exactly as before.

**Architecture:** A small module `frontend/src/features/tasks/task-details-route.ts` holds the address rules: `TASKS_PAGE = "/tasks"`, `taskDetailsPath(page, id)` (`/tasks/5` for the Tasks page, `${page}/tasks/5` for any other), and the history state a page's link sets (`openedFromPageState`, read by `isOpenedFromPage`). `TaskDetailsSheet` and `TaskLink` take an optional `page` prop (default `/tasks`). The three places tied to `/tasks` (spec: docs/canvas/plan.md, 0.2) change as follows:

1. `useBlocker`: guards the address the form first showed at (kept in `useState` in `TaskForm`) instead of `/tasks/${task.id}`. While the panel is on its way out after a close, the edits are no longer guarded, as before.
2. `close()`: `state.fromTasks` becomes `openedFromPageState`; without it, closing replaces the address with `{ pathname: page, search }` instead of `/tasks`.
3. `data-task-link`: stays the focus target, now documented as the marker any page puts on what opens the details. `TaskLink` builds its address from `page`.

**Tech Stack:** React 19, React Router 7 (data router, `useBlocker`), Base UI Dialog, Vitest + Testing Library.

**Spec:** issue #214 and docs/canvas/plan.md section 0.2.

## Global Constraints

- The Tasks page does not change: no edits to existing tests, `tasks-page.tsx` keeps calling the sheet without `page`.
- No new route in the app: Canvas adds its routes in #217. The test builds its own router with a stand-in page.
- `src/test/tasks.ts` selects `a[data-task-link]`, so the attribute name stays.

## Review Focus

1. Blocker: a navigation from the page after a discard, while the panel is still animating out, is not blocked (the guarded path is the task's, not the current one).
2. `navigate(-1)` only after a link with `openedFromPageState`: a deep link or a link without it replaces the address instead.
3. Existing task-details tests (`task-details.test.tsx`, `task-details-focus.test.tsx`) pass unchanged.

---

### Task 1: Tests for a page other than /tasks

**Files:**
- Create: `frontend/src/features/tasks/task-details-elsewhere.test.tsx`

- [x] **Step 1: Write the failing tests.** A memory router with a stand-in page at `/board/7` and `/board/7/tasks/:taskId` that renders `TaskLink page="/board/7"` and `TaskDetailsSheet page="/board/7"`. Cases: `taskDetailsPath` for `/tasks` and another page; the link opens `/board/7/tasks/5`; Escape closes back to `/board/7` by going back in history, focus on the link; a deep link with `?zoom=2` closes to `/board/7?zoom=2` by replacing; unsaved edits ask before Escape and before a navigation to another route.
- [x] **Step 2: Run them and see them fail** (`npx vitest run src/features/tasks/task-details-elsewhere.test.tsx`): the module is missing, then the link goes to `/tasks/5` and closing goes to `/tasks`.

### Task 2: The `page` prop

**Files:**
- Create: `frontend/src/features/tasks/task-details-route.ts`
- Modify: `frontend/src/features/tasks/task-card.tsx` (`TaskLink`)
- Modify: `frontend/src/features/tasks/task-details-sheet.tsx` (`TaskDetailsSheet`, `TaskForm`)

- [x] **Step 1:** Add the module and the props as in Architecture.
- [x] **Step 2:** Run the new tests: pass. Run the whole frontend suite, `tsc -b`, `eslint`, `prettier --check`, the build and `check:chunks`.

### Task 3: README

- [x] **Step 1:** A bullet under "Завдання: Kanban і список" on details outside `/tasks`: the address, the `page` prop, closing, focus, unsaved changes.
