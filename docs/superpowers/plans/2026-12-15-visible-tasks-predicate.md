# Shared visible-tasks predicate (#300) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The task reads that run their own `select(Task)` (the evening summary's done list and count, the deadline reminder candidates) use the same base predicate as the task list, so a future filter such as a soft delete reaches them too.

**Architecture:** `app/modules/tasks/service.py` gets `visible_tasks() -> ColumnElement[bool]`, the condition every task read shows. Today it is `true()`: there is no hidden task yet, so SQL and behaviour do not change (SQLAlchemy drops a `true()` inside `and_`). `_filtered`, `telegram.service.day_summary` (both queries) and `reminders.service.task_due_candidates` add it to their `where`, always through the module (`task_service.visible_tasks()`), so a test can replace it with `monkeypatch`.

**Tech Stack:** FastAPI backend, async SQLAlchemy 2, PostgreSQL, pytest.

**Spec:** issue #300: "a shared base predicate for visible tasks, used by `_filtered` and by these reads. `TaskListQuery` cannot express `completed_at` filters, so routing them through `list_user_tasks` does not fit." Reads named: `telegram.service.day_summary` (done list and count) and `reminders/service.py` (`task_due_candidates`).

## Global Constraints

- SQL stays in the services; routers and `bot.py` do not change.
- No schema change, no migration; behaviour and generated SQL of every query stay the same.
- `visible_tasks()` takes no `user_id`: ownership stays a separate condition, because `task_due_candidates` reads all users' tasks.
- Callers outside `tasks/service.py` import the module (`from app.modules.tasks import service as task_service`), never the function, so the predicate is looked up at call time.
- Out of scope: lookups by id (`session.get(Task, …)` in `task_service.get_task`, `reminders.snooze`, the reminder's still-current check) and the archive reads in `tasks/service.py`. A soft delete would decide those itself; they are named in the PR.

## Review Focus

1. `test_candidates_read_only_the_next_day_through_an_index[task_due_candidates]` still finds `ix_tasks_due_at` with both bounds: the predicate must not change the plan.
2. The existing #295 test that patches `_filtered` still passes: `_filtered` keeps its name and signature.
3. `done_total` and the done list come from the same condition: with a hidden done task both drop it, not only one (Task 1 test).
4. Import cycle: `reminders.service` importing `tasks.service` must not loop (`tasks.service` imports projects, files, users only); `python -c "import app.main, app.worker, app.bot"` passes.
5. The evening summary text tests (`test_evening_summary_*`) pass unchanged.

---

### Task 1: `visible_tasks()` in the task list and the evening summary

**Files:**
- Modify: `app/modules/tasks/service.py` (new function next to `_filtered`, lines 63-77; `_filtered` uses it)
- Modify: `app/modules/telegram/service.py` (`day_summary`, `done_in_day`, lines 264-275)
- Test: `tests/test_reminders.py` (next to `test_evening_summary_text`)

**Interfaces:**
- Produces: `def visible_tasks() -> ColumnElement[bool]` in `app/modules/tasks/service.py`; returns `true()`. Docstring: the condition for a task any read shows (the list, the bot, reminders); a future hidden state (soft delete) is added here.

- [ ] **Step 1: Write the failing test**

```python
async def test_day_summary_follows_the_visible_tasks_predicate(
    client, sessions, linked, monkeypatch
):
    """#300: a task hidden by the shared predicate is neither in the done
    list nor in its count, nor among the still-open ones."""
    for title in ("shown", "hidden"):
        task_id = await _task(client, linked, None, title=title)
        r = await client.patch(
            f"{TASKS}/{task_id}/status", json={"status": "done"}, headers=linked["headers"]
        )
        assert r.status_code == 200, r.text
    await _task(client, linked, timedelta(hours=-1), title="hidden")  # overdue, open
    monkeypatch.setattr(task_service, "visible_tasks", lambda: Task.title != "hidden")

    async with sessions() as s:
        summary = await telegram_service.day_summary(s, linked["id"], datetime.now(KYIV).date())

    assert [t.title for t in summary.done] == ["shown"]
    assert summary.done_total == 1
    assert (summary.open, summary.open_total) == ([], 0)
```

Imports to add if missing: `from app.modules.tasks import service as task_service`, `from app.modules.tasks.models import Task`, `from app.modules.telegram import service as telegram_service`.

- [ ] **Step 2: Run it to verify it fails**

Run: `pytest tests/test_reminders.py::test_day_summary_follows_the_visible_tasks_predicate -v`
Expected: FAIL (`monkeypatch.setattr` raises AttributeError: no `visible_tasks`).

- [ ] **Step 3: Implement `visible_tasks()`; `_filtered` and both `day_summary` queries use it**

`_filtered`: `select(Task).where(Task.user_id == user_id, visible_tasks())`. `day_summary`: `task_service.visible_tasks()` added to `done_in_day`.

- [ ] **Step 4: Run the test and the neighbours**

Run: `pytest tests/test_reminders.py -k "summary" tests/test_telegram_commands.py -k "open_tasks or summary" tests/test_tasks.py tests/test_task_list.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add app/modules/tasks/service.py app/modules/telegram/service.py tests/test_reminders.py
git commit -m "Tasks: evening summary reads through the shared visible-tasks predicate (#300)"
```

### Task 2: deadline reminders use `visible_tasks()`

**Files:**
- Modify: `app/modules/reminders/service.py` (`task_due_candidates`, lines 181-191; import `task_service`)
- Test: `tests/test_reminders.py` (after `test_task_due_within_lead_creates_one`)

**Interfaces:**
- Consumes: `task_service.visible_tasks()` from Task 1.

- [ ] **Step 1: Write the failing test**

```python
async def test_task_due_skips_tasks_hidden_by_the_visible_predicate(
    client, sessions, linked, monkeypatch
):
    """#300: a hidden task gets no deadline reminder."""
    shown = await _task(client, linked, timedelta(minutes=30), title="shown")
    await _task(client, linked, timedelta(minutes=30), title="hidden")
    monkeypatch.setattr(task_service, "visible_tasks", lambda: Task.title != "hidden")

    assert await _run(sessions, reminders.schedule_task_due) == 1
    [n] = await _stored(sessions, reminders.TASK_DUE)
    assert n.payload["task_id"] == shown
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pytest tests/test_reminders.py::test_task_due_skips_tasks_hidden_by_the_visible_predicate -v`
Expected: FAIL (`2 != 1`).

- [ ] **Step 3: Add `task_service.visible_tasks()` to the `where` of `task_due_candidates`**

- [ ] **Step 4: Run the reminders tests, the import check and the full checks**

Run: `pytest tests/test_reminders.py -q`, then `python -c "import app.main, app.worker, app.bot"`, `ruff check .`, `ruff format --check .`, `mypy app`, `pytest -q`.
Expected: all pass, including the index-plan test.

- [ ] **Step 5: Commit**

```bash
git add app/modules/reminders/service.py tests/test_reminders.py
git commit -m "Reminders: deadline candidates use the shared visible-tasks predicate (#300)"
```
