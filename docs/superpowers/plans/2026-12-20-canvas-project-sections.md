# Canvas project sections (#219) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage B2 of [docs/canvas/plan.md](../../canvas/plan.md), spec 6.5 and 7: a section may belong to a project. It shows the project's name and colour; a task card that lands in it from elsewhere moves its task to that project, with Undo; a card taken out never changes its task; an archived project's section takes no card; a deleted project's becomes a plain section with its last name. The side panel gets a Projects tab: a project dragged (or added with +) becomes a section, then "Add N open tasks" lays the project's open tasks in it.

**Architecture:**

- **API:** `SectionItemCreate.project_id` (one of the user's projects, archived too; another's or a missing one is 404 `project_not_found`). An update cannot change it (`_Parent` forbids extra fields). The server sets `data.name` to the project's name on create and on every data update, and `update_project` renames the sections of a renamed project in the same transaction, so `SET NULL` on delete leaves a plain section with the last name.
- **Locks:** a batch locks the projects of its new project sections FOR KEY SHARE right after the canvas row, before its deletes: a project delete (FOR UPDATE) waits or is seen first; a rename (FOR NO KEY UPDATE) does not wait on it, so it may then wait on the batch's items without a cycle.
- **Tasks change only from the client,** through the existing `PATCH /tasks/{id}` (`useChangeTaskProject`), never through `changes`: spec 6.5 and the plan's risk "the canvas changes tasks unnoticed".
- Frontend `sync.ts`: `Section.projectId`; an added section carries it to `create`; `dropSectionProjects` makes new project sections plain after a 404 `project_not_found` (the saver retries the rest).
- Frontend `sections.ts`: a `closed` section (an archived project's, marked by the editor) takes no task card, so dropping and "Move to section…" both refuse it.
- Frontend `project-sections.ts` (pure): `sectionProject`, `isClosed`, `projectMoves` (cards landing in an active project's section from elsewhere, whose task is in another project or none), `otherProjectSection` ("In another project"), `openTasksOf`, `gridIn`.
- Editor: drag label "Move to <Project>"; after a drop, "Move to section…", a task from the panel or "Move task back", the moves go out as PATCHes; a failed one puts its card back (a card from the panel leaves the canvas); the done ones get a notice with Undo (each task back to its own previous project, the card back to where it lay if still in that section; 409 says the previous project is archived). Project sections are not renamed.

## Review Focus

1. No path changes a task's project except a landing in an active project's section from elsewhere (`projectMoves`) and the explicit "Move task back".
2. The lock order of a batch with project sections against a project rename and delete.
3. Undo after the card was moved again: the card is not pulled back from another section.

---

### Task 1: API

**Files:** `app/modules/canvases/schemas.py`, `service.py`, `router.py`, `app/modules/projects/service.py`; `tests/test_canvas_project_sections.py`, `tests/test_canvas_sections.py`.

- [x] Tests: project section takes the project's name; archived project allowed; missing or foreign project 404 with nothing saved; `project_id` on a card 422; an update cannot set it; a data update keeps the project's name; renaming a project renames its sections on every canvas and no others; deleting it leaves a plain section with the last name; a card taken out keeps its task's project; duplicate keeps `project_id`.
- [x] Implement, see them pass; full `pytest`, `ruff`, `mypy`.

### Task 2: Overlay and sections

**Files:** `sync.ts`, `sync.test.ts`, `sections.ts`, `sections.test.ts`, `saver.ts`, `saver.test.ts`; `openapi.json`, `schema.d.ts`.

- [x] Tests: `projectId` from the server and the overlay; `project_id` only on a project section's create; `dropSectionProjects`; a closed section refuses cards (drop and menu) but takes a section; the saver makes a section plain after `project_not_found` and saves the rest.
- [x] Implement, see them pass.

### Task 3: Project section logic

**Files:** `project-sections.ts`, `project-sections.test.ts`.

- [x] Tests for each function, including: no move for a card taken out, moved inside, or dropped in an archived or deleted project's section.
- [x] Implement, see them pass.

### Task 4: Editor, nodes and panel

**Files:** `canvas-editor-page.tsx`, `section-node.tsx`, `task-node.tsx`, `tasks-panel.tsx`, `features/tasks/api.ts`, `src/test/canvas.ts`, `canvas-project-sections.test.tsx`.

- [x] Tests (jsdom): project section drawn with the project's name, no rename, archived grey, deleted plain; a card moved in PATCHes its task, the notice's Undo PATCHes back to none and puts the card back; Undo to a previous project; Undo 409 message; a failed move puts the card back; a card taken out sends no PATCH; the archived section is not in the menu; "In another project" with Move task back and Take card out; Projects tab adds a section and its open tasks without PATCHes.
- [ ] Browser check with `playwright-cli`: not done in this environment (no browser installed); left for the review.

### Task 5: Docs

- [x] README "Canvas", `docs/canvas/plan.md` B2 done, this plan ticked.
