# Limits on lists and amounts of user data (#329) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** the deferred Minor findings of the security review #241 (PR #327): one account must not be able to load the API without bounds.

**Decisions:**

- **GET /tasks:** `limit` defaults to `TASKS_PAGE_MAX` = 500 (the old maximum). The board and the archive read every page (`readAllPages`): the board needs all its tasks (a move names the card above it whatever the filter hides), and filters stay on the page.
- **GET /schedule:** the issue allows "a required range or a limit". A required range would break the conflict check of a long event (its range is the event itself) and the API's own clients; so pages instead: `limit` (default and max 500), `offset`, `X-Total-Count`, ordered by start then id. The calendar reads every page of its range.
- **Caps:** `TASKS_MAX_PER_USER` 10 000 (archived tasks count: they stay in the database and in the archive list), `EVENTS_MAX_PER_USER` 10 000, `HABITS_MAX_PER_USER` 200 (archived count). Checked under the lock each create already takes (lock_board, the schedule lock, the habit list lock), so two creates at once cannot both pass. 409 with `tasks_limit`, `events_limit`, `habits_limit`. `TooManyTasks` is a `NoRoomAtEnd`, so the bot's /add and quick add answer their "no room" reply without a change to the bot's files.
- **Downloads:** streamed, 1 MiB `substring()` per query, each read ends its transaction (no connection held while the client reads), `Content-Length` from `size`.
- **Database:** composite FKs `tasks (project_id, user_id) → projects (id, user_id)` and `schedule_events (task_id, user_id) → tasks (id, user_id)`, with `UNIQUE (id, user_id)` targets and `ON DELETE SET NULL (column)`. The migration clears crossed links first (the API never writes them).
- **Not here:** projects have no count cap (not in the issue); canvas items' `task_id` / `project_id` are still checked by the service only.

### Task 1: caps — [x] tests (409, archived count, other user, concurrency, bot), implement.
### Task 2: GET /tasks page — [x] tests, schema default, `listAllTasks` + vitest.
### Task 3: GET /schedule pages — [x] tests, router/service, calendar reads pages.
### Task 4: streaming download — [x] tests (chunks, transaction ended per chunk, deleted midway).
### Task 5: composite FKs — [x] migration tests (cleared links, refused rows, delete clears only the link, downgrade), models match (`alembic check`).
### Task 6: docs — [x] README, `.env.example`.
