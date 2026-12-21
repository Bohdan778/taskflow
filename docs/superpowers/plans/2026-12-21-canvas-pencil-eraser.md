# Canvas pencil and eraser (#224) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage C3 of [docs/canvas/plan.md](../../canvas/plan.md), spec 5.3, 6.6, 8.2 and 10: the Pen tool (P) draws free strokes, the Eraser tool (E) removes whole strokes.

**Architecture:**

- **No migration:** `canvas_items.kind` has had `drawing` since #215; the API only starts taking it.
- **API:** a new member of the `kind` union in `POST /canvases/{id}/changes`.
  - `drawing`: `data` = `DrawingData` (`extra="forbid"`): `points` 2–2000 pairs `[x, y]` (a dot is one point twice), each from 0 to the coordinate limit, relative to the item's `x` and `y` and rounded to one decimal by the server (spec 8.2); `size` `s` | `m` (default) | `l`; `color` `default` (the text's own) or one of the 8 palette names.
  - Every point lies within the item's `width` and `height` (on create and on update, also when only the size changes): the box is the stroke's frame, and the eraser and sections rely on it.
  - Like a shape: no task or project, lies in any section, holds nothing; data replaced whole on update, unknown fields 422.
  - The biggest stroke (2000 points of 999 999.9) stays under the 64 KB of an item's data, tested.
- **Batch size:** no split by size. A batch carries the strokes drawn in 500 ms (or while saves failed); each is at most ~50 KB, so Caddy's 16 MiB holds about 300 of the largest. Only paste (C4, #225) could put more in one batch; C4 decides there.
- **Frontend data (`sync.ts`):** a `Drawing` item next to `Shape`; an added one is an overlay entry with `element: "drawing"`. Pure helpers in `drawings.ts`: types, sizes (2, 4, 8 px), defaults, `drawingData()`, Ramer–Douglas–Peucker `simplify`, `toStroke()` (simplify until at most 2000 points, Shift: a straight line from the first point to the last, the frame with room for the thickest line, so a restyle never sticks out; points relative and rounded), `strokePath()` (SVG path), `strokeHit()` (does a circle touch the stroke).
- **Node (`drawing-node.tsx`):** an SVG polyline at the item's size; only the line itself takes the pointer (the empty frame lets clicks through to what lies under it). Selected: a dashed frame.
- **Editor:**
  - Pen (P): a layer over the canvas collects pointer events (spec 10) and shows the stroke as it is drawn; on release it becomes a drawing, in the section under its middle, on top of the other items. The pen stays on for the next stroke. A bar over the canvas picks the thickness (thin, medium, thick) and the color (default and the 8 names), kept for the next strokes.
  - Eraser (E): a layer over the canvas; a press or a drag removes every stroke the pointer touches (whole, not part of it), in one batch on release; touched strokes fade while dragging. Other items are never erased.
  - Select: a stroke is picked by its line, moved, removed with Delete; the selection bar changes its thickness and color.
- **Not here:** Ctrl+Z (C4, #225), resizing a stroke, erasing part of a stroke (spec: whole strokes only).

## Review Focus

1. Points always lie within the item's box, from the client and as the server checks them.
2. The eraser removes only drawings, and every one it touched.
3. A long stroke is simplified to at most 2000 points without losing its shape.

---

### Task 1: Backend

**Files:** `app/modules/canvases/schemas.py`, `service.py`, `tests/test_canvas_drawings.py`, `tests/test_canvas_changes.py`.

- [x] Tests: create with data and defaults, one decimal, thicknesses, a dot and 2000 far points; invalid data (1 or 2001 points, bad pairs, negative or outside the box, NaN, size, color, unknown field, task_id, project_id, size 0) is 422; update, and an update that leaves points outside or has data of another kind is 422; sections, holds nothing, repeat, erased with its lines, duplicate, preview.
- [x] See them fail, implement, see them pass; ruff, mypy, pytest; OpenAPI and API types.

### Task 2: Frontend data

**Files:** `drawings.ts`, `drawings.test.ts`, `sync.ts`, `sync.test.ts`.

- [x] Tests: RDP keeps corners and drops straight runs; `toStroke` frames, rounds, caps 2000 points, Shift straight line, a dot; `strokeHit`; drawings from the server and the overlay, created and updated in a batch.
- [x] Implement, see them pass.

### Task 3: Editor

**Files:** `drawing-node.tsx`, `canvas-editor-page.tsx`, `canvas-editor.css`, `canvas-drawings.test.tsx`, `e2e/canvas.e2e.ts`, README, `docs/canvas/plan.md`.

- [x] Tests: P and a drag draw a stroke with the picked thickness and color; the pen stays on; a stroke over a section lies in it; Shift draws a straight line; E and a drag over a stroke erase it and leave other items; the selection bar restyles a stroke.
- [x] Implement; Playwright scenario (draw, restyle, erase, reload) with screenshots in both themes; lint, format, typecheck, tests, build, chunks.
