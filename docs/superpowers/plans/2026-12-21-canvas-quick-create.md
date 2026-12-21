# Canvas Quick Create (#220) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage B3 of [docs/canvas/plan.md](../../canvas/plan.md), spec 6.4: a task made right on the canvas. The Task tool (`K`) or a double click on the empty canvas opens a title field at that place; Enter creates the task (`POST /tasks`) and its card there; Escape cancels. In an active project's section the task is made in that project. If the create fails, the field stays with its text and the error, so nothing typed is lost.

**Architecture:**

- **No API change:** `POST /tasks` already takes `project_id` and refuses an archived or foreign project (409 / 404); the card goes in through the usual `POST /canvases/{id}/changes` batch, after the task exists.
- `quick-create.ts` (pure): `quickRect` centres a card of the usual size (240 × 112) on the point; `quickPlace` finds the section under it with `dropTarget`, as for a dropped card (so a closed section, an archived project's, takes no card), and the project: only an active project section's; `quickTitle` trims and cuts to 200.
- `quick-create-field.tsx`: the card-sized form, drawn in canvas coordinates through React Flow's `ViewportPortal`, so it pans and zooms with the canvas. It shows "In <Project>." where the task will get a project. While waiting it is read-only with "Creating…"; a rejected submit shows the error and keeps the text and the focus. Leaving an empty field closes it; one with text stays.
- Editor: `Tool` gains `"task"` (tool bar, `K`, `Esc`, `Enter` opens the field in the middle of the view, a click opens it there and puts the tool away); a double click whose target is `.react-flow__pane` opens it (a section's inside lets clicks through, so that counts; a card's or a section header's double click keeps its own meaning). A new open while a field is open moves it with its text. Submit: `useCreateTask` with `priority: 3` and the project, then `addCard` at the place worked out again from the canvas as it is now, the new card selected and the focus back on the canvas.
- After the review (PR #350): the second placement reads the canvas through `asShown` (an archived project's section closed, as in the editor's items); `quickPlaceAfter` keeps the section only if it gives the project chosen at Enter; a visible notice "Created “…” in <Project>."; `useCreateTask({ waitForReload: false })`; no field in a project section while the project list is not loaded; the project list reloads after a 409.
- Not in canvas undo (spec 6.8): no canvas history exists yet (C4). The notice has Undo (the owner chose it, 21.12): it deletes the created task with `useDeleteTask()` (now also usable without a bound id) and takes its card off at once, unless the task's `updated_at` changed since it was made.

## Review Focus

1. Quick Create sets a project only in an active project's section, never in an archived one's or a plain one in it.
2. Nothing typed is lost: a failed create, a blur, a second double click.
3. The canvas's keys do not fire while typing in the field.

---

### Task 1: Placement logic

**Files:** `frontend/src/features/canvas/quick-create.ts`, `quick-create.test.ts`.

- [x] Tests: centred rect; no section, plain section, project section, a plain section inside a project section, an archived project's section, a deleted project's section, a collapsed section; title trimmed, blank is null, cut to 200.
- [x] Implement, see them pass.

### Task 2: Field and editor

**Files:** `quick-create-field.tsx`, `canvas-editor-page.tsx`, `canvas-quick-create.test.tsx`, `src/test/canvas.ts` (`POST /tasks` in `stubCanvasEditor`).

- [x] Tests: double click on the empty canvas creates the task and its card there (body, place, no section, selected); in a project section with `project_id` and the section as parent; no field on a card's double click; `K`, a click with the tool, `Esc` and `Enter`; Escape cancels with no request; blur closes an empty field and keeps one with text; a second double click moves the field with its text; Enter on a blank title does nothing; a refused create keeps the field, the text and the focus, and Enter tries again.
- [x] See them fail without the editor change, implement, see them pass.

### Task 3: Docs and checks

- [x] README Canvas section, this plan.
- [x] `npm run lint`, `format:check`, `typecheck`, `npm test`, `build`, `check:chunks`.
