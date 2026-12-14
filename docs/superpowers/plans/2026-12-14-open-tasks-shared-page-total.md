# open_tasks through list_user_tasks (#295) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `telegram.service.open_tasks` gets its filters, page and total from `task_service.list_user_tasks`, so a filter added to the task list (for example a soft delete in `_filtered`) also reaches the bot's `/tasks`.

**Architecture:** `list_user_tasks` gains an optional keyword `order_by`: a sequence of SQL order expressions that replaces the order from `params.sort` (the id tie-break is still appended). `open_tasks` keeps building its group `CASE` and calls `list_user_tasks(..., TaskListQuery(status=OPEN_STATUSES, limit, offset), order_by=(group, Task.priority))`. Its own `select`, `count() over()` and fallback `COUNT` are deleted. The REST API and the dashboard do not pass `order_by`, so their behaviour stays the same.

**Tech Stack:** FastAPI backend, async SQLAlchemy 2, PostgreSQL, pytest.

**Spec:** issue #295: "a small helper that takes a filtered `select` and an `order_by` and returns `(page, total)`, used by both". Risk named there: "if one copy changes, for example a new filter in `_filtered` such as a soft delete, the bot's `/tasks` silently misses it."

## Global Constraints

- SQL stays in the services (`app/modules/tasks/service.py`, `app/modules/telegram/service.py`); routers and `bot.py` do not change.
- `GET /tasks` and the dashboard behave exactly as before: the same order, the NULLs-last rule for `params.sort`, the id tie-break, and the total with a fallback `COUNT` for a page past the end.
- `open_tasks` keeps its signature `(session, user_id, now, limit=20, offset=0) -> tuple[list[Task], int]` and its order: group (Overdue 0, Today 1, Later 2, No date 3), then priority, then id.
- No schema change, no migration.

## Review Focus

1. A page past the end in `open_tasks` still returns `([], total)`, where the total is counted through `_filtered` (the existing `test_open_tasks_by_group_then_priority` checks `([], 5)`).
2. `params.sort` (including a descending sort such as `-due_at`) is ignored only when `order_by` is given; without it the order and NULLs-last rule are unchanged (existing tasks API tests).
3. The id tie-break is appended after `order_by` (equal group and priority → id ascending).
4. `open_tasks` with `limit` up to `TaskListQuery`'s `le=500` still validates (the bot uses 8, the default is 20).
5. The DST and midnight bucket tests from #271/#296 still pass unchanged.

---

### Task 1: `open_tasks` filters and counts through `list_user_tasks`

**Files:**
- Modify: `app/modules/tasks/service.py` (`list_user_tasks`, lines 79-108)
- Modify: `app/modules/telegram/service.py` (`open_tasks`, lines 287-321)
- Test: `tests/test_telegram_commands.py` (next to `test_open_tasks_by_group_then_priority`)

**Interfaces:**
- Produces: `async def list_user_tasks(session: AsyncSession, user_id: int, params: TaskListQuery, *, order_by: Sequence[ColumnElement[Any]] | None = None) -> tuple[list[Task], int]`. With `order_by` the query orders by `*order_by, Task.id`; without it the order is as before.

- [ ] **Step 1: Write the failing tests**

```python
async def test_open_tasks_follows_the_task_list_filters(sessions, kyiv_user, monkeypatch):
    """#295: a filter added to the task list (here: hide one title) reaches /tasks."""
    uid = kyiv_user["id"]
    shown = await _task(sessions, uid, "shown", priority=2)
    await _task(sessions, uid, "hidden", priority=1)
    original = task_service._filtered
    monkeypatch.setattr(
        task_service,
        "_filtered",
        lambda user_id, params: original(user_id, params).where(Task.title != "hidden"),
    )

    async with sessions() as s:
        tasks, total = await service.open_tasks(s, uid, datetime.now(KYIV))
        past_end, past_total = await service.open_tasks(
            s, uid, datetime.now(KYIV), limit=1, offset=5
        )

    assert [t.id for t in tasks] == [shown]
    assert total == 1
    assert (past_end, past_total) == ([], 1)


async def test_list_user_tasks_order_by_replaces_the_sort(sessions, kyiv_user):
    uid = kyiv_user["id"]
    a = await _task(sessions, uid, "b", priority=1)
    b = await _task(sessions, uid, "a", priority=2)
    c = await _task(sessions, uid, "a", priority=1)

    async with sessions() as s:
        tasks, total = await task_service.list_user_tasks(
            s, uid, TaskListQuery(sort="-priority"), order_by=(Task.title,)
        )

    assert [t.id for t in tasks] == [b, c, a]  # by title, ties by id; -priority ignored
    assert total == 3
```

(`Task` is imported from `app.modules.tasks.models`.)

- [ ] **Step 2: Run them to verify they fail**

Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_telegram_commands.py -k "follows_the_task_list_filters or order_by_replaces" -q`
Expected: 2 FAIL. The first fails on an assertion (the "hidden" task is listed and the total is 2). The second fails with `TypeError` (unexpected keyword `order_by`).

- [ ] **Step 3: Implement**

`list_user_tasks`: when `order_by` is given, order by `*order_by, Task.id`; otherwise build the order from `params.sort` as now. Add one docstring line about `order_by`. `open_tasks`: keep the `CASE` and return `await task_service.list_user_tasks(session, user_id, TaskListQuery(status=list(OPEN_STATUSES), limit=limit, offset=offset), order_by=(group, Task.priority))`. Remove the now-unused imports (`ruff check` shows them).

- [ ] **Step 4: Run the Telegram and task tests**

Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_telegram_commands.py tests/test_telegram_quick_add.py tests/test_tasks.py tests/test_dashboard.py -q`
Expected: all pass (the 2 new tests and the #271/#296 `open_tasks` tests among them).

- [ ] **Step 5: Commit**

```bash
git add app/modules/tasks/service.py app/modules/telegram/service.py tests/test_telegram_commands.py
git commit -m "Telegram: open tasks filtered and counted by the task list (#295)"
```
