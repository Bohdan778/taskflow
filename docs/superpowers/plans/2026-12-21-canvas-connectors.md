# Canvas connectors (#221) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** stage B4 of [docs/canvas/plan.md](../../canvas/plan.md), spec 6.7 and 6.10: lines between any two items of a canvas (task cards and sections for now), with an arrow at the end, at both ends or none, solid or dashed, a named color and a label of up to 100 characters. A line follows its items when they move, goes when one of them goes, and never changes a task. "Connect to…" in the selection bar does the same without dragging (WCAG 2.5.7).

**Architecture:**

- **No migration:** `canvas_connectors` exists since #215 (`client_id`, `source_id`, `target_id` with CASCADE, `data` jsonb, `CHECK source_id <> target_id`, data size check).
- **API:** `POST /canvases/{id}/changes` takes `"connectors": {"delete", "create", "update"}` next to `"items"`. A create names each end by `source_id` / `source_client_id` and `target_id` / `target_client_id` (one of each), so a line to a card made in the same batch goes in one request. Its `data` is `ConnectorData` (`extra="forbid"`): `arrows` `end` | `both` | `none` (default `end`), `line` `solid` | `dashed`, `color` a palette name (`default`, `blue`, `green`, `amber`, `red`, `violet`, `pink`, `teal`, `slate`: named, so the dark theme can show its own shade, spec 6.6), `label` stripped, up to 100, `source_side` / `target_side` `top` | `right` | `bottom` | `left` | null (where the line meets the item). An update replaces `data` whole; the ends never change. The answer gains `connectors`, `connector_ids` (client_id → id), `skipped_connectors` (updates of connectors gone) and `dropped_connectors` (client_ids of creates not saved because an end is not an item of this canvas).
- **Order in a batch:** first the locks on what it touches (tasks of new cards, existing items, lines; after the review, so a task delete cannot deadlock with it); then all item changes (deletes, creates, updates, sections), then connector deletes, creates and updates. A card taken off and put back in one batch keeps a line created after it.
- **Ends:** looked up by id or client_id among the canvas's shown items (`_shown_items`, also those created in the batch), rows locked `FOR KEY SHARE`, so a task deleted meanwhile either is gone first (the line is dropped) or waits for the batch (its cascade then takes the line). An end that is not there (removed in another tab, another canvas's, another user's) drops the create instead of refusing the batch, as a stale parent does for sections: no other canvas's item is ever linked and nothing tells a foreign id from a missing one. The same item at both ends is a 422.
- **Repeats:** a create whose client_id is a connector of this canvas returns it; with other ends it is `409 client_id_taken`.
- **Limit:** 2000 connectors per canvas, `409 canvas_connectors_limit` (spec 8.2), under the canvas lock.
- **GET** leaves out connectors with an end the user is not shown (a card of a foreign or hidden task written past the API).
- **After the review (PR #351):** a line keeps a side only where the user picked a handle (otherwise each end faces the other item wherever they move); removing items takes their lines off too; dropped lines are announced and the canvas is read again; a line in a collapsed section is not selected.
- **Frontend:** a separate overlay for connectors (`connectors.ts`, pure): add, change data, remove, and `buildConnectorBatch`, which sends a create only once both ends are on the server or created in the same batch, and forgets a line whose end is gone. `CanvasSaver` keeps both overlays and settles both. The editor draws them as React Flow edges (`connector-edge.tsx`: marker, dash, color token, label); every node gets four handles (`top`, `right`, `bottom`, `left`), shown on the selected item and, with the Connector tool (`C`), on all of them; a connection ends anywhere on an item (`ConnectionMode.Loose`, `connectionRadius`). A selected line shows its own bar: arrows, line, color, label, Delete. "Connect to…" in the item bar lists the other items. Taking items off takes their lines off too.
- **Not here:** Ctrl+Z (C4, #225); moving an end of a line to another item.

## Review Focus

1. A connector never links items of two canvases or users (test of isolation).
2. A stale batch (an end removed elsewhere) is saved without the line, not refused.
3. Removing items removes their lines locally, and the server's cascade agrees.

---

### Task 1: Backend

**Files:** `app/modules/canvases/schemas.py`, `service.py`, `router.py`, `tests/test_canvas_connectors.py`, `tests/test_data_isolation.py`.

- [x] Tests: create between two cards and read back; a card made in the same batch by client_id; default data; every style field; label stripped, 101 characters 422; unknown field 422; both ends given twice or not at all 422; same item at both ends 422; an end on another canvas, of another user, missing: dropped, nothing saved, rest of the batch saved; repeat returns the same; repeat with other ends 409; update replaces data, unknown id skipped; delete, unknown delete does nothing; deleting an item, a task, the canvas takes its lines; a card removed and put back in one batch with a line to it; limit 409; duplicate copies lines; GET hides a line to a hidden card; updated_at moves.
- [x] See them fail, implement, see them pass; ruff, mypy, pytest.

### Task 2: Frontend data and saver

**Files:** `frontend/src/features/canvas/connectors.ts`, `connectors.test.ts`, `saver.ts`, `saver.test.ts`, `api` types (`openapi.json`, `schema.d.ts`).

- [x] Tests: connectors drawn from server and overlay; add, change, remove; batch with ends on the server, ends created in the batch, an end not saved yet waits, an end gone drops it; removed and sent without id sends the create again; settle by version; result applied (deleted, skipped, dropped, cascaded with items).
- [x] Implement, see them pass.

### Task 3: Editor

**Files:** `connector-edge.tsx`, `task-node.tsx`, `section-node.tsx`, `canvas-editor-page.tsx`, `canvas-editor.css`, `canvas-connectors.test.tsx`.

- [x] Tests: lines drawn from the canvas; "Connect to…" creates one; a line's bar changes arrows, line, color, label and removes it; Delete on a selected line; removing a card removes its lines; `C` picks the tool.
- [x] Implement; README Canvas section; lint, format, typecheck, tests, build, chunks.
