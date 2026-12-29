# AI Usage Log and Limits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every question to the assistant is recorded without its text, and the server's free Cloudflare account is shared fairly: a few questions a day per user and a daily cap for the whole site, which no two requests at once can pass.

**Architecture:** A new table `ai_usage_log`, one row per question. `service.start_question` checks the limits and inserts the row under a Postgres advisory lock, then commits; `service.finish_question` writes the tokens and the cost after the model answered. The chat (#36) calls both around its tool loop; `GET /api/v1/ai/usage` shows the counts (#423). A beat task deletes old rows.

**Tech Stack:** SQLAlchemy 2 async, Alembic, Pydantic settings, Celery beat, pytest on a local `_test` database.

**Spec:** GitHub issue #37.

## Global Constraints

- Settings only through `app/core/config.py`; the schema only through Alembic; logic in `app/modules/ai/service.py`, routers thin.
- No text of a question or an answer in the table or in a log: the table has no text column for it, the service never receives it.
- The day is the UTC day, as Cloudflare's free limit (resets 00:00 UTC).
- Limits of the server's key count in Postgres, not Redis: `app/core/rate_limit.py` skips its limits when Redis is down, which would let the whole free budget through.
- Not here: the chat endpoint and its tool loop (#36), the page (#423).

## Decisions (rulings, for review)

1. **One question = one call of the chat**, with all its rounds of tools. The row is the question; tokens of every round add up in it.
2. **Defaults:** `AI_FREE_QUESTIONS_PER_DAY=5` per user; `AI_FREE_NEURONS_PER_DAY=8000` for the site (2,000 below Cloudflare's 10,000, for estimates that are low and for questions still running); `AI_NEURONS_PER_QUESTION=100` reserved while a question runs (measured: about 45 on average, #422).
3. **Reserve, then settle.** `start_question` inserts the row with the reservation as its cost, so a running question already counts; `finish_question` replaces it with the estimate from the real tokens. A failure before any token was spent removes the row: the question did not count. A request that died leaves its row with the reservation: it counts, on the safe side.
4. **Cost:** Neurons for Cloudflare at the default model's price (9,091 / 27,273 per million tokens in / out, the same used by `scripts/ai_quality.py`); USD for the user's own Anthropic key at `claude-haiku-5-5`'s $0.10 / $0.50 per million. One column `estimated_cost` with `cost_unit`.
5. **Confirmed email** is required for the server's key only when SMTP is configured (`SMTP_HOST`); without mail nobody could confirm.
6. **Own key:** no daily limit, no lock; the row is still written.
7. **Rate limit for both keys:** a new rule `ai_chat_per_user` (`RATE_LIMIT_AI_CHAT_PER_USER=20` per `RATE_LIMIT_AI_CHAT_WINDOW_MINUTES=10`) in `rate_limit.py`; the chat's route (#36) hits it.
8. **Retention:** `AI_USAGE_RETENTION_DAYS=90`; a beat task `ai.purge_usage` every hour. With the account the rows go by `ON DELETE CASCADE`.

## Review Focus

1. Two requests at once with one question left → one passes, one is refused (test with `tests/locks.py`).
2. The site cap is reached by others → refused with its own error, even for a user with questions left.
3. A question that failed after the model spent tokens → counted with those tokens; one that spent none → not counted.
4. Own key → never refused by the daily limits, still logged.
5. Midnight UTC → yesterday's questions do not count.

---

### Task 1: Table and migration

**Files:** `app/modules/ai/models.py`, `app/models/__init__.py`, `migrations/versions/a7c9e1b3d5f8_ai_usage_log.py`; test `tests/test_ai_usage.py` (create)

- [ ] Failing tests: the table has no column for text of a question or answer; deleting a user deletes their rows.
- [ ] `AIUsage` model and migration; `test_migrations` drift check passes.
- [ ] Commit.

### Task 2: Start and finish a question, limits

**Files:** `app/core/config.py`, `app/modules/ai/providers.py`, `app/modules/ai/cloudflare.py`, `app/modules/ai/service.py`, `scripts/ai_quality.py`; test `tests/test_ai_usage.py`

**Interfaces:**
- `start_question(session, user: User, chosen: ChosenModel, *, now=None) -> int` raises `EmailNotConfirmed`, `DailyLimitReached`, `SiteLimitReached`; commits.
- `finish_question(session, question_id, chosen, usage: Usage, outcome: UsageOutcome) -> None`; commits.
- `AIProvider.cost(usage) -> Cost` on both providers.

- [ ] Failing tests: 5 questions pass and the 6th is refused; the next UTC day counts from 0; the site cap refuses; own key passes over both; unconfirmed email with SMTP refused, without SMTP passes; finish writes tokens and cost; a failure with no tokens removes the row; with tokens it stays; two at once with one left → one passes.
- [ ] Implement; tests pass. Commit.

### Task 3: Rate limit rule

**Files:** `app/core/config.py`, `app/core/rate_limit.py`; test `tests/test_ai_usage.py`

- [ ] Failing test: `rate_limit.hit` with `ai_chat_per_user()` refuses the 21st within the window.
- [ ] Implement. Commit.

### Task 4: Retention

**Files:** `app/core/config.py`, `app/modules/ai/service.py`, `app/worker.py`; tests `tests/test_ai_usage.py`

- [ ] Failing tests: `purge_old_usage` deletes rows older than the retention, keeps newer; beat schedules `ai.purge_usage`.
- [ ] Implement. Commit.

### Task 5: API

**Files:** `app/modules/ai/schemas.py`, `app/modules/ai/router.py`, `app/main.py`; tests `tests/test_ai_usage.py`

- [ ] Failing tests: `GET /api/v1/ai/usage` for server key (asked, limit, remaining, resets_at), own key (no limit), no model; another user's questions do not count; 401 without a token.
- [ ] Implement. Commit.

### Task 6: Docs and generated files

**Files:** `README.md`, `.env.example`, `frontend/openapi.json`, `frontend/src/lib/api/schema.d.ts`, `PLAN.md`

- [ ] `python -m scripts.export_openapi frontend/openapi.json`, `npm run gen:api`.
- [ ] Full `pytest`, `ruff check .`, `ruff format --check .`, `mypy app`. Commit.
