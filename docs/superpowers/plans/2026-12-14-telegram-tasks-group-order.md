# /tasks: groups contiguous across pages (#271) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/tasks` in the bot sorts open tasks by group first (Overdue → Today → Later → No date) and by priority within a group, so every group is contiguous across pages and page 1 never shows an incomplete "Overdue".

**Architecture:** `telegram.service.open_tasks` gets its own query (the generic `TaskListQuery(sort=...)` cannot sort by "start of the user's day"): `ORDER BY` a `CASE` over `due_at` against the local day bounds, then `priority`, then `id`. The bounds come from a `now` the caller passes, the same `now` the bot uses to draw the group headers, so the SQL bucket and the shown header of a task always agree (also at midnight).

**Tech Stack:** FastAPI backend, async SQLAlchemy 2, PostgreSQL, aiogram 3.34, pytest.

**Spec:** issue #271 (first option, chosen by the owner 2026-12-14): "Sort `/tasks` by group first (Overdue → Today → Later → No date) and by priority within a group. Then each group is contiguous across pages."

## Global Constraints

- SQL lives in `app/modules/telegram/service.py`; `bot.py` stays HTTP-thin (no queries).
- Groups are the bot's existing ones (`bot._group_of`): no due date → No date; local due day before today → Overdue; equal → Today; after → Later. "Local" is the timezone from the user's settings; day bounds via `user_service.midnight(day, zone)` (DST-safe).
- Within a group: priority ascending (P1 first), ties by task id ascending.
- Open tasks are `OPEN_STATUSES` (todo, in_progress) of this user only.
- Page size stays `TASKS_PAGE = 8`; the page past the last still shows the last (existing behaviour of `tasks_reply`).
- No schema change, no migration.

## Review Focus

1. A task due exactly at local midnight (start of today / start of tomorrow) and on a DST-change day: the SQL bucket must equal `bot._group_of` (Today includes `start`, excludes `end`).
2. `now` is taken once per reply and used by both the query and the headers; a reply built across midnight must not show a task under one header on page N and under another bucket's position.
3. The `total` and the page come from one snapshot (window count as in `list_user_tasks`); a page past the end still returns the correct total.
4. Done/archived tasks and other users' tasks never appear (status and user filters kept).
5. The `✓` buttons stay in the shown order (`_in_shown_order`) and the `done:<id>:t:<page>` callback re-renders the same page with the new order.

---

### Task 1: `open_tasks` orders by group, then priority

**Files:**
- Modify: `app/modules/telegram/service.py` (`open_tasks`, around line 287)
- Test: `tests/test_telegram_commands.py` (next to `test_open_tasks_by_priority_and_total`, around line 176)

**Interfaces:**
- Produces: `async def open_tasks(session: AsyncSession, user_id: int, now: datetime, limit: int = 20, offset: int = 0) -> tuple[list[Task], int]` — `now` is aware, in the user's zone (what `user_now` returns); `now.date()` is the local today.

- [ ] **Step 1: Write the failing tests**

Use the file's helpers `_task`, `_local`, `_kyiv_today`, `KYIV` (the `kyiv_user` fixture's zone is Europe/Kyiv).

```python
async def test_open_tasks_by_group_then_priority(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    nodate_p1 = await _task(sessions, uid, "no date", priority=1)
    later_p2 = await _task(
        sessions, uid, "later", priority=2, due_at=_local(day + timedelta(days=2), time(9))
    )
    today_p3 = await _task(sessions, uid, "today p3", priority=3, due_at=_local(day, time(18)))
    overdue_p5 = await _task(
        sessions, uid, "overdue", priority=5, due_at=_local(day - timedelta(days=3), time(9))
    )
    today_p1 = await _task(sessions, uid, "today p1", priority=1, due_at=_local(day, time(20)))
    now = datetime.now(KYIV)

    async with sessions() as s:
        tasks, total = await service.open_tasks(s, uid, now, limit=10)
        past_end, past_total = await service.open_tasks(s, uid, now, limit=2, offset=10)

    assert [t.id for t in tasks] == [overdue_p5, today_p1, today_p3, later_p2, nodate_p1]
    assert total == 5
    assert (past_end, past_total) == ([], 5)


async def test_open_tasks_groups_by_the_day_of_now(sessions, kyiv_user):
    """The buckets follow the `now` passed in, at local midnight bounds."""
    uid = kyiv_user["id"]
    day = _kyiv_today() + timedelta(days=10)  # a day the clock is not on
    at_start = await _task(sessions, uid, "at start", priority=3, due_at=_local(day, time(0)))
    at_end = await _task(
        sessions, uid, "at end", priority=1, due_at=_local(day + timedelta(days=1), time(0))
    )
    before = await _task(
        sessions, uid, "before", priority=4, due_at=_local(day, time(0)) - timedelta(minutes=1)
    )
    now = datetime.combine(day, time(12), tzinfo=KYIV)

    async with sessions() as s:
        tasks, _ = await service.open_tasks(s, uid, now)

    # before → Overdue, at start → Today, at end (next midnight) → Later.
    assert [t.id for t in tasks] == [before, at_start, at_end]
```

Also change `test_open_tasks_by_priority_and_total` to call `service.open_tasks(s, uid, datetime.now(KYIV), limit=2)`; its assertions stay (all its tasks have no due date, so priority order holds).

- [ ] **Step 2: Run them to verify they fail**

Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_telegram_commands.py -k open_tasks -q`
Expected: 3 FAIL with `TypeError` (unexpected positional argument / `now`).

- [ ] **Step 3: Implement `open_tasks(session, user_id, now, limit=20, offset=0)`**

Day bounds: `start = user_service.midnight(now.date(), now.tzinfo)`, `end = user_service.midnight(now.date() + timedelta(days=1), now.tzinfo)` (`now.tzinfo` is the user's `ZoneInfo`; annotate/convert for mypy as needed). Query: `select(Task, func.count().over())` where `Task.user_id == user_id`, `Task.status.in_(OPEN_STATUSES)`; order by

```python
(
    case(
        (Task.due_at.is_(None), 3),
        (Task.due_at < start, 0),
        (Task.due_at < end, 1),
        else_=2,
    ),
    Task.priority,
    Task.id,
)
```

then `.limit(limit).offset(offset)`. An empty page with `offset > 0` returns `[]` and a separate `COUNT` (same as `task_service.list_user_tasks`). Update the docstring: group order, then priority, then id; `now` fixes the local day so the caller's headers match.

- [ ] **Step 4: Run them to verify they pass**

Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_telegram_commands.py -k open_tasks -q`
Expected: 3 passed.

- [ ] **Step 5: Commit**

```bash
git add app/modules/telegram/service.py tests/test_telegram_commands.py
git commit -m "Telegram: open tasks sorted by group, then priority (#271)"
```

### Task 2: `/tasks` pages use the group order; README

**Files:**
- Modify: `app/modules/telegram/bot.py` (`tasks_reply`, around line 369)
- Modify: `README.md` (Telegram section, line with "`/tasks`: відкриті задачі за пріоритетом")
- Test: `tests/test_telegram_commands.py` (next to `test_tasks_pages_of_eight`)

**Interfaces:**
- Consumes: `service.open_tasks(session, user_id, now, limit=, offset=)` from Task 1.

- [ ] **Step 1: Write the failing test**

```python
async def test_tasks_low_priority_overdue_is_on_page_one(sessions, linked):
    """#271: Overdue is complete on page 1, whatever the priority."""
    uid = linked["id"]
    day = _kyiv_today()
    for n in range(8):
        await _task(sessions, uid, f"Task {n}", priority=1)
    late = await _task(
        sessions, uid, "Old bill", priority=5, due_at=_local(day - timedelta(days=4), time(9))
    )

    telegram = await feed(sessions, _says("/tasks"))

    [message] = telegram.sent()
    assert message.text is not None
    assert message.text.startswith("<b>🔴 Overdue</b>\n<b>Old bill</b>  ·  P5")
    assert "Task 7" not in message.text  # pushed to page 2
    assert _buttons(message)[0][0] == ("✓ Old bill", f"done:{late}:t:0")
    assert _buttons(message)[-1] == [("1/2", "noop"), ("›", "tasks:1")]
```

- [ ] **Step 2: Run it to verify it fails**

Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_telegram_commands.py -k "low_priority_overdue" -q`
Expected: FAIL (TypeError from `open_tasks` without `now`; after Task 1 the bot call is the broken one).

- [ ] **Step 3: Pass `now` in `tasks_reply`**

Both `service.open_tasks` calls in `tasks_reply` pass the `now` already taken at its top. Docstring: "grouped, groups in order across pages, by priority within a group".

- [ ] **Step 4: README**

Replace "відкриті задачі за пріоритетом (`P1` найважливіший), по 8 на сторінку" with: відкриті задачі по групах Overdue → Today → Later → No date, у групі за пріоритетом (`P1` найважливіший), по 8 на сторінку; група йде підряд через сторінки, тож прострочені завжди на початку першої (#271).

- [ ] **Step 5: Run the Telegram tests**

Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_telegram_commands.py tests/test_telegram_quick_add.py -q`
Expected: all pass (existing `/tasks` tests keep their order: their tasks are either one group or already in group order).

- [ ] **Step 6: Commit**

```bash
git add app/modules/telegram/bot.py tests/test_telegram_commands.py README.md
git commit -m "Telegram: /tasks keeps each group on consecutive pages (#271)"
```
