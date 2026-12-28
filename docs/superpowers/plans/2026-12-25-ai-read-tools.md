# AI Read Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five read-only tools through which the assistant's model reads the user's tasks, projects, calendar, free time and analytics.

**Architecture:** One new file, `app/modules/ai/tools.py`: a registry of tools, each a name, a description, a Pydantic model of its arguments and an async function over an existing service. The chat (#36) needs two things from it: `tool_specs()` for the model and `run_tool(...)` to answer a tool call. Nothing in it knows a provider.

**Tech Stack:** FastAPI app, async SQLAlchemy, Pydantic 2, pytest.

**Spec:** GitHub issue #34.

## Global Constraints

- No SQL in `tools.py`: only calls to the tasks, projects, schedule, analytics and users services.
- No migration, no new route, no frontend, no new dependency. `frontend/openapi.json` does not change.
- The tools change none of the user's data. `run_tool` does not commit; its docstring says the caller does (`user_service.get_settings` may insert a missing settings row).
- `user_id` comes from the server only and is never a tool argument.
- Days in arguments are the user's local days; times in results are ISO 8601 with the user's UTC offset.
- Logs hold the tool's name and the user's id, never arguments or results.
- Tool names, descriptions and error texts in English; README in Ukrainian.
- Commits without `Co-Authored-By`; the PR says `Closes #34`.

## Decisions (rulings, for review)

1. **Local days, not UTC instants, as arguments** (`2026-12-25`). A small model gets offsets wrong; the server already converts with `user_service.midnight`. Both ends are included, as people say "from Monday to Friday".
2. **Small answers.** Every token counts against the free limit (#422), so: 20 tasks by default and 50 at most, 100 events, 100 projects, 100 free slots, 20 projects and 20 habits in analytics, descriptions cut to 200 characters. Each list says how many there are, or that there are more, so the model does not take a part for the whole.
3. **`get_tasks` without a status gives open tasks** (todo, in_progress). That is what planning needs; done and archived ones on request.
4. **Errors go to the model as results** (`is_error`), so it can correct the call. A bug or a database error is still raised: the chat decides what the user sees.
5. **`null` for an optional argument means "not given"**: small models often fill every field. An unknown argument is an error, so a `user_id` from the model is refused, not ignored.
6. **`get_analytics` leaves out the trend** (up to 53 buckets a year); the totals answer the summary scenario.
7. **Schemas without `$ref`**: not every provider resolves them. Statuses are a `Literal`, not the enum.

## Review Focus

1. A task due at 23:30 local on the last day asked for → included; one due at 00:00 the next day → not.
2. Free time asked for today → no slot starts in the past; a range fully in the past → an empty list, not an error.
3. A foreign `project_id` in `get_tasks` → the same empty answer as a missing one.
4. More tasks than the limit → `total` is the real number.
5. Arguments that are not an object, or `due_from` after `due_to` → an error result, not an exception.

---

### Task 1: Registry, `run_tool` and `get_projects`

**Files:**
- Create: `app/modules/ai/tools.py`
- Test: `tests/test_ai_tools.py`

**Interfaces:**
- Consumes: `project_service.list_user_projects(session, user_id, status, limit, offset)`
- Produces:
  - `ToolSpec(name: str, description: str, input_schema: dict[str, Any])`, frozen dataclass
  - `ToolResult(content: dict[str, Any], is_error: bool = False)`, frozen dataclass; `content` is JSON-ready
  - `tool_specs() -> list[ToolSpec]`
  - `async run_tool(session: AsyncSession, user_id: int, name: str, arguments: Any) -> ToolResult`
  - `ToolArgs(BaseModel)` with `extra="forbid"`, base of the argument models; `TOOLS: dict[str, Tool]`

- [ ] **Step 1: Failing tests.** A `session` fixture over `db_engine`; data made through the API with `client`, as in `tests/test_free_slots.py`.
  - `test_specs_are_plain_json_schemas`: every spec's schema has `type == "object"`, `additionalProperties is False`, no `"$ref"` in its `json.dumps`, no `user_id` property.
  - `test_unknown_tool_is_an_error_result`: `is_error`, the text names the available tools.
  - `test_arguments_that_are_not_an_object_are_an_error_result`: for `None`, `"x"`, `[1]`.
  - `test_unknown_argument_is_an_error_result`: `{"user_id": other_id}` → `is_error`, the text names the field.
  - `test_null_argument_is_not_given`: `{"include_archived": None}` answers as `{}`.
  - `test_get_projects`: active only by default; `include_archived: true` adds the archived; the other user's never. Item: `id, name, description, status`. `more` is true with 101 projects (limit 100).
  - `test_log_has_no_content`: with `caplog`, a project's name and the arguments are not in the records; the tool's name is.
- [ ] **Step 2:** `pytest tests/test_ai_tools.py -q` → FAIL, no module `tools`.
- [ ] **Step 3: Implement.** Order in `run_tool`: unknown name → not a dict → drop top-level `None` values → `model_validate` → run. A `ValidationError` becomes `{"error": "<field>: <message>; ..."}` from `errors(include_input=False, include_url=False, include_context=False)`. `more` comes from asking the service for one row over the limit.
- [ ] **Step 4:** the same command → PASS.
- [ ] **Step 5:** commit `AI tools: registry and get_projects (#34)`.

### Task 2: `get_tasks`

**Files:** Modify `app/modules/ai/tools.py`; test `tests/test_ai_tools.py`

**Interfaces:**
- Consumes: `task_service.list_user_tasks(session, user_id, TaskListQuery) -> (tasks, total)`, `user_service.get_settings`, `user_service.midnight(day, zone)`, `analytics.schemas.Day`
- Produces: arguments `status: list[Literal["todo","in_progress","done","archived"]]`, `priority: list[1..5]`, `project_id`, `due_from: Day`, `due_to: Day`, `limit: 1..50 = 20`; result `{timezone, total, tasks: [{id, title, description, status, priority, category, project_id, start_at, due_at, estimated_minutes}]}`; helper `_local(value: datetime | None, zone: ZoneInfo) -> str | None`

- [ ] **Step 1: Failing tests**
  - `test_get_tasks_gives_open_tasks_by_deadline`: done one left out; earliest deadline first, no deadline last.
  - `test_get_tasks_days_are_local_and_inclusive`: Europe/Kyiv, `due_from = due_to = 2030-01-14`: due 21:30Z that day (23:30 local) in, 22:00Z (00:00 local next day) out; `due_at == "2030-01-14T23:30:00+02:00"`.
  - `test_get_tasks_says_how_many_there_are`: 3 tasks, `limit: 2` → 2 tasks, `total == 3`; `limit: 51` → `is_error`.
  - `test_get_tasks_cuts_long_descriptions`: 5000 characters → 200 and `…`.
  - `test_get_tasks_from_after_to_is_an_error_result`.
  - `test_get_tasks_of_a_foreign_project_is_empty`: the same content as for a missing project id.
- [ ] **Step 2:** `pytest tests/test_ai_tools.py -q -k get_tasks` → FAIL.
- [ ] **Step 3: Implement** with `TaskListQuery(sort="due_at", ...)`; its upper bound is exclusive, so `due_to` becomes the midnight after that day.
- [ ] **Step 4:** the same command → PASS.
- [ ] **Step 5:** commit `AI tools: get_tasks (#34)`.

### Task 3: `get_calendar` and `get_free_time`

**Files:** Modify `app/modules/ai/tools.py`; test `tests/test_ai_tools.py`

**Interfaces:**
- Consumes: `schedule_service.list_user_events_page(session, user_id, start, end, limit=, offset=) -> (events, total)`, `schedule_service.find_free_slots(session, user_id, start, end, min_duration)`
- Produces: both take `start: Day`, `end: Day` (included, at most 31 days); `get_free_time` also `min_minutes: 1..1440 = 30`. Results: `{timezone, total, events: [{id, title, description, start, end, task_id}]}` and `{timezone, working_hours: {start, end, days}, more, slots: [{start, end, minutes}]}`

- [ ] **Step 1: Failing tests**
  - `test_get_calendar_gives_local_times`: Kyiv, one event, offset `+02:00`; the other user's event is absent.
  - `test_get_calendar_includes_the_last_day`.
  - `test_get_free_time_is_working_hours_without_events`: Monday 2030-01-14, an event 10:00–11:00 local → 09:00–10:00 (60) and 11:00–18:00 (420).
  - `test_get_free_time_never_starts_in_the_past`: `tools._now` patched to 12:10 local that day → the first slot starts 12:10.
  - `test_get_free_time_in_the_past_is_empty`: `is_error` false, `slots == []`.
  - `test_range_over_31_days_is_an_error_result` and `test_end_before_start_is_an_error_result`, for both tools.
- [ ] **Step 2:** `pytest tests/test_ai_tools.py -q -k "calendar or free_time or range or end_before"` → FAIL.
- [ ] **Step 3: Implement.** `_now() -> datetime` is the only clock. Slots are cut to the first 100, `more` says so.
- [ ] **Step 4:** the same command → PASS.
- [ ] **Step 5:** commit `AI tools: get_calendar and get_free_time (#34)`.

### Task 4: `get_analytics`

**Files:** Modify `app/modules/ai/tools.py`; test `tests/test_ai_tools.py`

**Interfaces:**
- Consumes: `analytics_service.period_figures(session, user_id, PeriodQuery) -> AnalyticsPeriod`
- Produces: arguments of `PeriodQuery` with `extra="forbid"`; result: the `AnalyticsPeriod` fields without `trend` and `granularity`; `projects`, `time_allocation` and `habits` at most 20 each, with `more: true` if any was cut

- [ ] **Step 1: Failing tests**
  - `test_get_analytics_matches_the_api`: `tasks` equals that of `GET /analytics/period?period=week`; no `trend`.
  - `test_get_analytics_needs_a_period`: `{}` → `is_error`.
  - `test_get_analytics_cuts_long_lists`: 21 habits → 20, `more` true.
  - `test_no_tool_shows_another_users_data`: the other user has a project, task, event and habit whose names contain `SECRET`; for every name in `TOOLS`, with arguments that cover them, `"SECRET"` is not in the result. The arguments are a dict by tool name, and a missing name fails, so a new tool must be added.
- [ ] **Step 2:** `pytest tests/test_ai_tools.py -q -k "analytics or another_users"` → FAIL.
- [ ] **Step 3: Implement** through `model_dump(mode="json", exclude=...)`. Keep the largest entries: projects by `created + completed`, habits by `marks`; `time_allocation` is already sorted.
- [ ] **Step 4:** the same command → PASS.
- [ ] **Step 5:** commit `AI tools: get_analytics (#34)`.

### Task 5: README and checks

**Files:** Modify `README.md` (section «AI-асистент»)

- [ ] **Step 1:** a paragraph on the five tools, their limits, local days and where the code is.
- [ ] **Step 2:** `ruff check .`, `ruff format --check .`, `mypy app`, the full `pytest` → all green; `python -m scripts.export_openapi frontend/openapi.json` → no diff.
- [ ] **Step 3:** commit `README: AI read tools (#34)`; then review, push and PR as `CLAUDE.md` says.
