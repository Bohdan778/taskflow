# Canvas undo, copy and keys (#225) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage C4 of [docs/canvas/plan.md](../../canvas/plan.md), spec 6.1, 6.2 and 6.8: Undo/Redo of canvas actions (100 steps), copy/paste (also between canvases), Duplicate, layer order, alignment guides while dragging, and the keys of spec 6 that were missing. Plus the Undo of "Convert to task" deferred from C1 (#222).

**Architecture:**

- **No backend change:** everything goes through `POST /canvases/{id}/changes`; a restored item is a create with its old `client_id` (the server has no row for it after the delete) or an update of every field (the delete has not gone out yet).
- **History (`history.ts`):** a step holds, for each item and line an action touched, how it was drawn before and after (`null`: not on the canvas). The saver says after every `change()` / `changeConnectors()` what its overlays were before and after (`setOnEdit`); `CanvasHistory` reads the drawn items and lines at the first and the last edit of one action (one task of the browser, closed in a microtask) and makes one step from them. So every kind of item and every way of changing it is covered without each action knowing about the history.
  - Undo applies the step's `before`, Redo its `after`: an item that is there gets its fields (`changeItems`), one that is gone comes back whole (`restoreItems`, an entry with the add markers and `sent` when the server has it, so taking it off again always sends a delete), one that was not there goes. Lines the same way (`restoreConnectors`).
  - 100 steps (spec 6.8), until the page reloads; a new action drops what Redo had.
  - Not in the history, because they change tasks (spec 6.8): Quick Create's card (its notice's Undo deletes the task), "Convert to task" (its notice's Undo, new here, deletes the task when unchanged and brings the note and its lines back where the card is), the card put back after a project move failed or was undone. Items those take off are dropped from every step (`forget`), so Ctrl+Z never brings back a converted note.
  - A note's size that follows its new text is merged into the step that changed the text (`amend`), not a step of its own.
- **Copy and paste (`clipboard.ts`):** a clip is the selection (with every item the selected sections hold) and the lines between its items, placed relative to its top left corner, as JSON with a mark. Ctrl+C and Ctrl+V are the page's `copy` and `paste` events, taken only while the focus is on the canvas and not in a field; the last copy is also kept in the tab for a paste with an empty clipboard. Pasted text is checked: unknown kinds and broken values dropped, sizes and texts brought within the API's limits, sections never three deep.
  - Paste: new client_ids, layers on top in the copied order, top-level items in no section. On the canvas it was copied on, a step of 24 px from the copy (each paste of the same copy one step further) while that is in view; elsewhere, in the middle of the view. A card whose task is on this canvas already (or not known here) is left out with its lines, and the notice says so (spec 6.2).
  - Ctrl+D (and "Duplicate" in the selection's "More actions" menu): the same without the clipboard, 24 px from the original.
  - **Batch size:** no split by size: a copy bigger than 8 MB (half of Caddy's 16 MiB for a batch) is refused with a message, and a paste that would pass 2000 items too.
- **Layers:** `]` / `[` and "Bring to front" / "Send to back" in the menu set `z` over or under every other item, keeping the selection's order; sections keep theirs (they are always under what they hold).
- **Alignment (`snap.ts`):** while dragging, the frame of the dragged items snaps edges and middles to those of the items around (6 screen px), and pink guide lines show what they line up with; Alt turns it off (spec 6.2).
- **Keys:** Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+D, `[`, `]`, arrows (1 px, with Shift 10 px), `+` / `−`. Undo and Redo buttons in the top bar.
- **Not here:** Tab order, Outline, arrows on the empty canvas (D1, #226); wheel zoom under drawing tools (#356).

## Review Focus

1. Ctrl+Z never changes a task: after a card went into a project section, Undo puts the card back and the project stays.
2. An item brought back by Undo is saved right whether its delete went out or not, and taking it off again sends a delete.
3. Pasted text cannot produce a batch the API refuses for good.

---

### Task 1: Data and history

**Files:** `sync.ts`, `connectors.ts`, `saver.ts`, `history.ts`, tests next to them.

- [x] Tests: `restoreItems` / `restoreConnectors` as create, as update, delete when taken off again, card's task and section's project kept; steps, merge, cap at 100, forget, plan of each side; the history class (one step per task, untracked, amend, forget); the saver's edits.
- [x] Implement, see them pass.

### Task 2: Copy, paste and guides

**Files:** `clipboard.ts`, `snap.ts`, tests.

- [x] Tests: what a copy takes, reading back and checking pasted text (limits, nesting, lines), paste places and layers, cards left out; snapping and guides.
- [x] Implement, see them pass.

### Task 3: Editor

**Files:** `canvas-editor-page.tsx`, `canvas-editor.css`, `canvas-undo.test.tsx`, `e2e/canvas.e2e.ts`, README, `docs/canvas/plan.md`.

- [x] Tests: the must-have test above; a removed note and its line back and gone again; the buttons; a converted note never comes back with Ctrl+Z and the notice's Undo brings it back; Duplicate; copy and paste on the same canvas and from another one; a copy in a field left to it; `]` / `[`, the menu; Ctrl+A and arrows.
- [x] Implement; Playwright scenario (snap with a guide, Alt, Undo/Redo, Duplicate, Delete and Undo, copy and paste, reload) with screenshots in both themes; lint, format, typecheck, tests, build, chunks.
