# Canvas sections (#218) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage B1 of [docs/canvas/plan.md](../../canvas/plan.md), spec 6.3: plain sections (project sections are B2, #219). The API takes items of kind `section` and a parent for every item; a section is a frame with a name that groups items, moves with its contents, nests one level (a section in a section, never three deep), collapses to its header with "N items", and is removed either alone or with its contents. The Section tool (F) draws one; an item dropped in a section becomes its content and one dragged out stops being it; "Move to section…" in the selection bar does the same without dragging.

**Architecture:**

- **Coordinates stay absolute.** `x`, `y` of every item are canvas coordinates, whatever its section. The list's preview, `freeSpot` and the limits keep working unchanged; moving a section sends its contents' new places in the same batch (one atomic `changes`, spec 9). React Flow's `parentId` is not used: it wants relative positions and clamps children to the parent, and the editor moves the contents itself during the drag.
- **Parents by `client_id`.** `create` and `update` take `parent_client_id` (uuid or null) or `parent_id` (int or null), not both. The server resolves the parent after the batch's creates, so a section drawn around cards (a create and N updates in one batch) or a section whose create answer was lost works. A parent that is not on the canvas (deleted in another tab) leaves the item without a section, like the `SET NULL` of a deleted section, so a stale batch never fails forever. A parent that is not a section, the item itself, or nesting deeper than spec 6.3 allows is a 422.
- **Depth rule (spec 6.3, "глибина ≤ 2"):** a section may lie in a section that lies in none; a section that holds sections lies in none. Checked in the service for every item whose parent the batch set (after the whole batch, so the order of updates does not matter).
- **Section data:** `{"name": 1–100 chars, "collapsed": bool}`, `extra=forbid`; at least 160 × 96. `project_id` stays a 422 until B2.
- Frontend `sync.ts`: the overlay generalises from cards to items: an entry adds a task card or a section, and `fields` may hold `parent` (a client_id or null) and a section's `data`. `itemsOf(items, overlay)` gives cards and sections with `parent` as a client_id.
- Frontend `sections.ts` (pure): `descendants`, `depth`, `dropTarget(items, moved, rects)` (the smallest open section containing the item's middle where the depth rule allows it), `sectionTargets` for the menu, `capture` (what a drawn frame takes in), `fitInto` (a place inside a section for "Move to section…", growing the section when needed), `countContents`.
- Frontend `section-node.tsx`: the frame with its header (name, rename by double click or the pencil, collapse chevron, "N items" when collapsed) and a resize control on the corner when selected.
- Editor: Select (V) / Section (F) tool bar; drawing a frame (or a click for a 480 × 320 one); dragging a section moves its contents live and saves them in one batch; drop target highlighted while dragging; removing a section asks "Remove section only" / "Remove section and its contents"; collapsed contents are hidden; "Move to section…" menu.

## Global Constraints

- Tasks never change from here: sections only group cards (project sections, which do change a task, are B2).
- A deleted section never deletes a task: "and its contents" removes the cards from the canvas, the tasks stay.
- No migration: the enum value, `parent_id` and its `SET NULL` came with A1 (#215).

## Review Focus

1. The depth rule and cycles: checked once after the whole batch, for each item whose parent changed.
2. Moving a section with a card of it also selected: the card moves once, not twice.
3. Overlay: a section and the cards drawn into it in one batch; a section removed before its create answer came back.

---

### Task 1: API takes sections and parents

**Files:** `app/modules/canvases/schemas.py`, `service.py`, `router.py`; `tests/test_canvas_sections.py`.

- [x] Tests: create a section (defaults, name stripped, too small, too long a name, unknown data key, `project_id` 422); create cards into a section by `parent_client_id` in the same batch and by `parent_id`; both parent fields 422; parent not a section 422; self 422; section in section ok, three deep 422 (both ways: putting a section with sections into one, and putting a section into an inner one); a cycle 422; parent gone → null; move out with `parent_client_id: null`; rename and collapse; removing a section leaves its contents with no parent; duplicate keeps nesting; a repeated batch is safe.
- [x] Implement, see them pass; `ruff`, `mypy`.

### Task 2: Overlay with sections and parents

**Files:** `frontend/src/features/canvas/sync.ts`, `sync.test.ts`; `openapi.json`, `schema.d.ts`.

- [x] Tests: `itemsOf` maps `parent_id` to client ids and lays the overlay's parent and data on top; an added section goes out as a create with its data; a parent goes out as `parent_client_id`; a section removed before its answer goes out as the repeat first; the existing card tests pass with `itemsOf`.
- [x] Implement, see them pass.

### Task 3: Section logic

**Files:** `sections.ts`, `sections.test.ts`.

- [x] Tests for each function above, including the depth rule from both sides and the smallest containing section.
- [x] Implement, see them pass.

### Task 4: Section node, tool and editor

**Files:** `section-node.tsx`, `canvas-editor-page.tsx`, `canvas-editor.css`, `canvas-editor-page.test.tsx`, `src/test/canvas.ts`, `canvas-preview.tsx` if needed.

- [x] Tests (jsdom): sections drawn with name and "N items" when collapsed and their cards hidden; collapse saves `data.collapsed`; rename saves the name; Remove section only / with contents send the right batch; "Move to section…" sends the card's parent and place; the Section tool button and F.
- [x] Browser check with `playwright-cli`: draw a section around cards, drag a card in and out, drag the section with its cards, nest one level and refuse the third, collapse, both removals, reload, light and dark.

### Task 5: Docs

- [x] README "Canvas", `docs/canvas/plan.md` B1 done, this plan ticked.
