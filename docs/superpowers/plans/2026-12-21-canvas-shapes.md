# Canvas shapes (#223) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage C2 of [docs/canvas/plan.md](../../canvas/plan.md), spec 5.3 and 6.6: shapes on the canvas (rectangle, rounded rectangle, ellipse, diamond) with a fill, a border and text inside.

**Architecture:**

- **No migration:** `canvas_items.kind` has had `shape` since #215; the API only starts taking it.
- **API:** a new member of the `kind` union in `POST /canvases/{id}/changes`.
  - `shape`: `data` = `ShapeData` (`extra="forbid"`): `shape` `rectangle` (default) | `rounded` | `ellipse` | `diamond`; `fill` `none` or one of the 8 palette names (`blue` by default); `border` `none`, `default` (the text's own color, the default) or one of the 8 names; `text` up to 2000 characters (may be empty, line breaks kept).
  - Width and height at least 24 (a shape smaller than that cannot be picked up), at most the coordinate limit.
  - An update checks `data` against the item's kind, fills the defaults in and refuses unknown fields, as for notes; a shape narrower than 24 is a 422.
  - No task or project; a shape may lie in any section, a project section included (spec 6.5: no effect on it), and holds no items.
- **Colors by name:** the server keeps the name; `canvas-editor.css` gives each fill and border a light and a dark shade (spec 6.6), the same palette as notes.
- **Frontend data (`sync.ts`):** a `Shape` item next to `Note` and `Text`; an added one is an overlay entry with `element: "shape"`; `itemsOf` and `buildBatch` handle it. Pure helpers in `shapes.ts`: the types, palettes, defaults, `shapeData()` from the server's data, the name of a shape ("rectangle", "ellipse"…) and the inset that keeps the text inside an ellipse or a diamond.
- **Node (`shape-node.tsx`):** an SVG of the shape at the item's own size (not measured from its text: the user sets it), with the text centered inside and cut off at the shape's edge. A double click, Enter or "Edit" edits the text with the same field as notes (`note-node.tsx` exports it). Selected, a corner handle resizes it (as a section's); the editor keeps the live size while dragging and saves the end size.
- **Editor:** tool Shape (S). While it is on, a bar over the canvas picks the kind of shape (rectangle by default, the last one picked stays for the next); a drag draws the shape (Shift: a square or a circle), a click puts one of 160×100 with its middle there, Enter puts one in the middle of the view. The new shape lies in the section under it, on top of the other items, and is selected. The selection bar of one shape: kind, fill, border, "Edit". Move to section, Connect to and Remove work for it as for other items.
- **Not here:** Ctrl+Z (C4, #225), copy/paste (C4), several shapes restyled at once.

## Review Focus

1. A shape's data is validated as strictly as a note's (unknown fields, lengths, names) on create and on update.
2. A resize saves the end size once, never under 24, and never moves the shape's other corner.
3. The text of an ellipse or a diamond stays inside the shape.

---

### Task 1: Backend

**Files:** `app/modules/canvases/schemas.py`, `service.py`, `tests/test_canvas_shapes.py`, `tests/test_canvas_changes.py`.

- [x] Tests: a shape is created with defaults filled in and read back; every kind, fill and border is taken; invalid data (2001 characters, unknown kind, fill `default`, unknown color, unknown field, a task_id, a project_id, 23 wide or high) is 422; update of kind, fill, border, text and size; an update with data of the wrong kind or a size under 24 is 422; shapes lie in sections, project sections too, and hold nothing; a repeat returns the same; lines join shapes; duplicate copies them.
- [x] See them fail, implement, see them pass; ruff, mypy, pytest.

### Task 2: Frontend data

**Files:** `sync.ts`, `sync.test.ts`, `shapes.ts`, `shapes.test.ts`, API types (`openapi.json`, `schema.d.ts`).

- [x] Tests: shapes drawn from the server and from the overlay; created and updated in a batch; `shapeData` fills defaults and drops unknown values; names; text insets.
- [x] Implement, see them pass.

### Task 3: Editor

**Files:** `shape-node.tsx`, `note-node.tsx`, `canvas-editor-page.tsx`, `canvas-editor.css`, `canvas-shapes.test.tsx`, `e2e/canvas.e2e.ts`, README.

- [x] Tests: `S` and a click put a rectangle there, selected; the bar's kind picks an ellipse for the next one; a drag draws one of that size; Enter with the tool puts one in the middle; kind, fill and border from the selection bar; a double click edits the text and Escape saves it; a shape drawn in a section lies in it; Connect to and Remove name it.
- [x] Implement; Playwright scenario (drag, click, kind, colors, text, the resize handle) with screenshots in both themes; lint, format, typecheck, tests, build, chunks.
