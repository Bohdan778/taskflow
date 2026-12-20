# Canvas A1: canvases and task cards, batched /changes (#215) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the backend of Canvas stage A: a user keeps up to 100 canvases, puts their own tasks on them as cards (up to 2000 items a canvas) and saves every change of a canvas in one atomic, safely repeatable batch. Nothing in Tasks, Dashboard or Projects changes.

**Architecture:** a new module `app/modules/canvases/` (models, schemas, service, router). Three new tables (`canvases`, `canvas_items`, `canvas_connectors`) in one migration, NOT NULL at once (the tables are new). `kind` is a Postgres enum with all six values (spec 8.3); the request schemas are a discriminated union by `kind` that has only `task` for now, so any other kind is a 422. The service owns every query and lock; the router maps service errors to HTTP. A batch locks the canvas row (FOR NO KEY UPDATE), so batches of one canvas run one after another and the item limit and the one-card-per-task rule are checked against committed rows; the new cards' tasks go through `task_service.ensure_all_linkable`, `ensure_linkable` for many tasks in one query (FOR KEY SHARE in id order, #81). Creating and duplicating take an advisory lock of the user's canvases (`CANVASES_LOCK = 215`) for the 100-canvas limit.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Alembic, Pydantic 2, pytest; the frontend only regenerates `openapi.json` and `schema.d.ts`.

**Spec:** issue #215, `docs/canvas/spec.md` sections 8 (data, limits, migration) and 9 (API), `docs/canvas/plan.md` A1.

## Global Constraints

- Existing tables and endpoints do not change (plan principle 5). `ensure_linkable` stays as is; `ensure_all_linkable` beside it checks a batch's tasks in one query (review of #345: 2000 calls took 0.8 s locally).
- `GET /canvases/{id}` returns `tasks` (TaskRead of every card), not `projects`.
- Batch shape, forward-compatible with connectors (B4) and other kinds (B1, C1): `{"items": {"create": [...], "update": [...], "delete": [...]}}`; B4 adds `"connectors"` with the same three lists. The answer: `items` (every created, replayed or updated item as saved), `ids` (`client_id → id` of the created and replayed ones) and `skipped` (ids of updates whose item is no longer on the canvas).
- Order inside a batch: delete, then create, then update (review of #345: a card removed and put back in one batch must stay). Repeat of a `client_id` already on the canvas returns that item and changes nothing; the same `client_id` twice in one batch, or the same id twice in `update`, is a 422.
- Limits from spec 8.2 that apply now: 100 canvases a user, 2000 items a canvas (counted after the batch), coordinates within ±1,000,000 and finite, `data` at most 64 KB (a CHECK too), a task card 200–480 wide and at least 72 high (spec 6.2).
- Errors: foreign or missing canvas or task → 404; card for a task already on the canvas → 409 `task_already_on_canvas`, also when the UNIQUE index catches it; limits → 409 `canvas_limit` / `canvas_items_limit`.

## Review Focus

1. Atomicity: no error path commits a part of a batch.
2. Locks: batch and duplicate lock the canvas before anything else; no lock order that deadlocks against task delete (task row, then its cards) or another batch.
3. Isolation: no endpoint reads or writes another user's canvas, item or task; a card that points at a foreign task (written past the API) leaks neither the task nor the card.
4. Idempotency of `create` by `client_id`, and no 500 from a UNIQUE violation.

---

### Task 1: tables and migration

**Files:** create `app/modules/canvases/__init__.py`, `app/modules/canvases/models.py`, `migrations/versions/c2e4a6b8d0f1_create_canvases.py`; modify `app/models/__init__.py`.

- [x] Models with the constraints of spec 8.1 plus: `ck_canvases_name_not_blank`, description length check, `ck_canvas_items_data_size` / `ck_canvas_connectors_data_size` (`octet_length(data::text) <= 65536`), indexes on every FK column that a cascade or SET NULL looks up (`task_id`, `project_id`, `parent_id`, `source_id`, `target_id`).
- [x] Migration; `alembic check` shows no drift (tests/test_migrations.py runs upgrade, check and downgrade).

### Task 2: canvases CRUD

**Files:** create `app/modules/canvases/schemas.py`, `service.py`, `router.py`; modify `app/main.py`; test `tests/test_canvases.py`.

- [x] Tests: create (201, name stripped, blank or 101 characters 422), list newest first with `items_count` and `preview` (at most 50 rects), get, patch (name null 422, description null clears), delete (204, tasks stay), 101st canvas 409 `canvas_limit`, every endpoint 404 on another user's canvas.
- [x] Implement, run, commit.

### Task 3: batch changes and the canvas read

**Files:** modify `schemas.py`, `service.py`, `router.py`; test `tests/test_canvas_changes.py`.

- [x] Tests: create cards and get them back with `tasks`; replay of the same batch creates nothing new; update moves and resizes, a missing id is `skipped`; delete of a missing id is a no-op; kinds other than `task` 422; a card too narrow 422 (create and update); foreign task 404 and nothing written; the second card of one task 409 `task_already_on_canvas` (in one batch and across batches); one bad element leaves the canvas untouched; 2000 items pass, 2001 give 409 `canvas_items_limit`; task deleted → its cards gone from every canvas; canvas deleted → tasks stay; foreign task inserted past the API is not in `GET`.
- [x] Implement, run, commit.

### Task 4: races, duplicate, contract, docs

**Files:** modify `service.py`, `router.py`; test `tests/test_canvas_races.py`, `tests/test_canvases.py`, `tests/test_data_isolation.py`, `tests/test_openapi_patch_nullability.py`; regenerate `frontend/openapi.json`, `frontend/src/lib/api/schema.d.ts`; modify `README.md`, `docs/canvas/spec.md` (batch shape), `docs/canvas/plan.md`, `PLAN.md`.

- [x] Tests: card for a task being deleted → 404, not 500 (#81); a card inserted past the API while a batch waits on the UNIQUE index → 409, not 500; two batches at once cannot pass the item limit; duplicate copies items (new ids, same `client_id`s) and counts toward the 100 limit; duplicate of another user's canvas 404.
- [x] Implement, regenerate the contract, README section «Canvas», full check (ruff, ruff format, mypy, pytest, openapi diff, frontend gen:api/typecheck), commit.
