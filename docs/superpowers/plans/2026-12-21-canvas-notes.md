# Canvas notes and text (#222) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage C1 of [docs/canvas/plan.md](../../canvas/plan.md), spec 6.4 and 6.6: notes (coloured stickers) and text (captions without a background) on the canvas, edited in place, and "Convert to task" for a note. Caddy's body limit for the batch endpoint is raised, as the review of #345 asked.

**Architecture:**

- **No migration:** `canvas_items.kind` has had `note` and `text` since #215; the API only starts taking them.
- **API:** two new members of the `kind` union in `POST /canvases/{id}/changes`.
  - `note`: `data` = `NoteData` (`extra="forbid"`): `text` up to 2000 characters (may be empty, line breaks kept), `color` one of 8 names (`yellow` by default, `orange`, `red`, `pink`, `violet`, `blue`, `green`, `gray`). Width 40 to 480 (the note grows with its text up to 480, spec 6.6), height at least 40.
  - `text`: `data` = `TextData`: `text` up to 2000, `size` `s` | `m` | `l` | `xl` (default `m`), `bold` (default false), `color` `default` or one of the 8 names. Width and height any positive size.
  - An update checks `data` against the item's kind (like a section's), fills the defaults in and refuses unknown fields; a note wider than 480 is a 422.
  - Neither kind has a task or a project; both may lie in any section, a project section included (spec 6.5: no effect on them).
- **Colors by name:** the server keeps the name; the frontend maps each to a light and a dark shade in `canvas-editor.css` (spec 6.6), as connectors do.
- **Caddy:** `POST /api/v1/canvases/{id}/changes` gets its own limit of 16 MiB (2000 notes of 2000 Cyrillic characters is about 8 MB as JSON); every other request keeps 1 MiB. Drawings (C3, #224, up to 64 KB of data each) decide then whether the client splits a batch by size.
- **Frontend data (`sync.ts`):** `Note` and `Text` items next to `Card` and `Section`; an added one is an overlay entry with `element: "note" | "text"` and its `data`; `itemsOf` and `buildBatch` handle them.
- **Pure helpers (`notes.ts`):** palettes with names, sizes, defaults, `noteToTask(text)` (spec 6.4: the first line is the title, cut to 200 with the whole text as the description when longer; otherwise the other lines are the description; null for an empty note) and `convertedLines` (the note's lines moved to the card).
- **Nodes:** `note-node.tsx` (both `NoteCardNode` and `TextCardNode`). The node has no width set: it is as big as its text (a hidden copy of the text sizes it, the textarea lies over it while editing), a note between 160 and 480 wide. React Flow measures it; the editor uses the measured size for sections, lines and placement, and saves it after an edit of the item (not on every load, so another font never makes a save).
- **Editor:** tools Note (N) and Text (T): a click places one there (Enter: in the middle of the view) and opens it for typing; a double click or Enter edits; Escape, Ctrl+Enter or leaving the field ends the edit. A text left empty goes away. The selection bar of one note: color, "Convert to task" (disabled for an empty note), "Edit"; of one text: size, bold, color. Move to section, Connect to and Remove work for them as for other items.
- **Convert to task:** `POST /tasks` (in the project of the active project section the note lies in, as Quick Create), then one change: the note goes, a card of the new task takes its place in the same section and on the same layer, and each line of the note is made again to the card (same data). A 409 for an archived project reloads the projects and says so; the note stays.
- **Not here:** resizing notes by hand, Ctrl+Z (C4, #225), shapes (C2, #223), Undo of a conversion (C4).

## Review Focus

1. A note's or text's data is validated as strictly as a section's (unknown fields, lengths, colours) on create and on update.
2. Converting a note never loses its lines or puts the card in a section of another project.
3. The measured size is saved only after an edit, never on load.

---

### Task 1: Backend

**Files:** `app/modules/canvases/schemas.py`, `service.py`, `tests/test_canvas_notes.py`.

- [x] Tests: a note and a text are created with defaults filled in and read back; invalid data (2001 characters, unknown color, unknown field, a task_id, a project_id, a note 481 wide) is 422; update of text, color, size, bold; an update with data of the wrong kind is 422; notes lie in sections, project sections too; a repeat returns the same; a client_id of a card reused for a note is 409; lines join notes; duplicate copies them.
- [x] See them fail, implement, see them pass; ruff, mypy, pytest.

### Task 2: Frontend data

**Files:** `sync.ts`, `sync.test.ts`, `notes.ts`, `notes.test.ts`, API types (`openapi.json`, `schema.d.ts`).

- [x] Tests: notes and texts drawn from the server and from the overlay; created and updated in a batch; `noteToTask` for one line, several lines, a long first line, an empty note, blank lines before the text; `convertedLines`.
- [x] Implement, see them pass.

### Task 3: Editor

**Files:** `note-node.tsx`, `canvas-editor-page.tsx`, `canvas-editor.css`, `canvas-notes.test.tsx`, `e2e/canvas.e2e.ts`, `caddy/Caddyfile`, README.

- [x] Tests: `N` and a click make a note being edited, typing and Escape save it; `T` makes a text, an empty one goes; color, size and bold from the bar; Convert to task posts the task (with the section's project) and puts its card where the note was with the note's lines; Convert is disabled for an empty note.
- [x] Implement; Playwright scenario with screenshots in both themes; lint, format, typecheck, tests, build, chunks.
