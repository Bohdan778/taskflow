# Telegram Mini App sign-in (initData) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `POST /api/v1/auth/telegram` takes the Mini App's `initData`, checks Telegram's signature with the bot token, and returns an access token for the TaskFlow account linked to that Telegram user.

**Architecture:** The check is a pure function in `app/modules/telegram/service.py` built on aiogram's `safe_parse_webapp_init_data` (already a dependency), plus an age check on `auth_date`. `app/modules/auth/service.py` turns a checked Telegram user id into a token through the existing link (`telegram_accounts`) and `create_access_token(user.id, user.token_version)`. The router only does HTTP: 503 / 401 / 403 / 429.

**Tech Stack:** FastAPI, async SQLAlchemy, aiogram 3.34 (`aiogram.utils.web_app`), pytest + httpx, fakeredis.

**Spec:** GitHub issue #204 (Mini App), its acceptance line "вхід за `initData` з перевіркою підпису (тест на підроблений підпис)". This PR is the backend part only (`Refs #204`, not `Closes`): the menu button, the frontend in Telegram and `themeParams` wait for HTTPS (#243, #244). Telegram's rules: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

## Global Constraints

- Settings only through `app/core/config.py`; no `os.environ` elsewhere.
- Business logic in `service.py`, routers thin (CLAUDE.md).
- API errors in the `{"error": {"code","message","details"}}` format; a code of its own where a client must tell two errors of one status apart (`ApiError(..., code=...)`).
- No schema change: the link table `telegram_accounts` already maps `telegram_user_id` to `user_id`.
- `frontend/openapi.json` and `frontend/src/lib/api/schema.d.ts` are regenerated (`python -m scripts.export_openapi frontend/openapi.json`, then `npm run gen:api` in `frontend/`): CI diffs both.
- The bot token, initData and hashes never go into logs or error messages.

## Decisions (rulings, for review)

1. **Age limit.** `auth_date` older than `TELEGRAM_INIT_DATA_MAX_AGE_MINUTES` (new setting, default **60**, `gt=0`, `le=1440`) is refused; so is an `auth_date` more than **60 s** in the future (clock skew). initData is a bearer credential: a leaked copy works until it is too old. Cost if wrong: a Mini App left open over an hour must be reopened to sign in again once the 30-minute access token runs out.
2. **Not linked → 403 `telegram_not_linked`**, distinct from 401 `invalid_init_data`, so the Mini App can show "link your account in Settings" instead of "try again".
3. **Rate limit:** the same per-address login limit as the password login (`rate_limit.login_per_ip()`), counted before the check. No new settings. Cost if wrong: password and Telegram logins share one budget per address.
4. **Bot not configured → 503**, the same message as `/telegram/link-token`.
5. One generic 401 message for every bad initData (no hash, bad signature, unparseable, no `user`, too old): the answer does not tell a forger which part failed.

## Review Focus

1. initData with a field changed after signing (e.g. another `user.id`) → 401, not a sign-in as someone else.
2. initData signed with a different bot's token → 401.
3. A valid initData of a Telegram user whose link was removed (logout-all, #313, unlinks) → 403, never a token.
4. initData whose `user` is not JSON, or has no `id` → 401, not a 500.
5. A huge body → 422 (length cap), not slow parsing.

---

### Task 1: The initData check

**Files:**
- Modify: `app/core/config.py` (setting next to `TELEGRAM_LINK_TOKEN_TTL_MINUTES`)
- Modify: `.env.example` (the new setting, commented, with its default)
- Modify: `app/modules/telegram/service.py`
- Test: `tests/test_telegram_login.py` (new)

**Interfaces:**
- Produces: `class InvalidInitData(ValueError)`; `def checked_telegram_user_id(init_data: str, *, bot_token: str, now: datetime) -> int` in `app/modules/telegram/service.py`: the `user.id` of signed, fresh initData, else raises `InvalidInitData`.
- Produces: test helper `sign(bot_token: str, fields: dict[str, str]) -> str` in `tests/test_telegram_login.py`, written from Telegram's docs with `hmac`/`hashlib` directly (not aiogram), returning the url-encoded query string with `hash`.

- [ ] **Step 1: Write the failing tests** (unit, no database)
  - `test_signed_fresh_init_data_gives_the_user_id`: `fields = {"auth_date": str(int(now.timestamp())), "user": json.dumps({"id": 777, "first_name": "Ann"}), "query_id": "AAA"}` → `777`.
  - `test_forged_hash_is_refused`: valid string with the last hex digit of `hash` changed → `InvalidInitData`.
  - `test_signed_with_another_bot_is_refused`: signed with `"999:other"` → `InvalidInitData`.
  - `test_field_changed_after_signing_is_refused`: sign with user id 777, then replace it with 778 in the string → `InvalidInitData`.
  - `test_too_old_is_refused` (auth_date = now − 61 min) and `test_just_within_age_is_accepted` (now − 59 min).
  - `test_from_the_future_is_refused` (now + 2 min) and `test_small_clock_skew_is_accepted` (now + 30 s).
  - `test_malformed_is_refused`, parametrized: `""`, `"garbage"`, no `hash`, signed with no `user`, signed with `user="not json"`, signed with `user='{"first_name":"A"}'` → `InvalidInitData` each.
  - `test_max_age_setting_bounds`: `Settings(_env_file=None, TELEGRAM_INIT_DATA_MAX_AGE_MINUTES=0)` and `=1441` raise `ValidationError`; default is 60.
- [ ] **Step 2: Run, expect FAIL** — `pytest tests/test_telegram_login.py -q` → ImportError on `checked_telegram_user_id`.
- [ ] **Step 3: Implement** the setting and `checked_telegram_user_id`: `safe_parse_webapp_init_data(bot_token, init_data)` inside `try`, catching `ValueError` and pydantic `ValidationError` (both → `InvalidInitData`); `user is None` → `InvalidInitData`; age check as in Decision 1 against `settings.TELEGRAM_INIT_DATA_MAX_AGE_MINUTES`.
- [ ] **Step 4: Run, expect PASS** — same command.
- [ ] **Step 5: Commit** — `Telegram: initData is checked by its signature and age (#204)`.

### Task 2: The sign-in endpoint

**Files:**
- Modify: `app/modules/auth/schemas.py` (`TelegramLogin`)
- Modify: `app/modules/auth/service.py`, `app/modules/auth/router.py`
- Modify: `frontend/openapi.json`, `frontend/src/lib/api/schema.d.ts` (regenerated)
- Test: `tests/test_telegram_login.py`

**Interfaces:**
- Consumes: `checked_telegram_user_id`, `InvalidInitData` (Task 1); `telegram_service.linked_user_id(session, telegram_user_id) -> int | None`.
- Produces: `class TelegramLogin(BaseModel): init_data: str = Field(min_length=1, max_length=4096)`; `class TelegramNotLinked(ValueError)` and `async def telegram_login(session, init_data: str) -> str` in `app/modules/auth/service.py`; route `POST /auth/telegram` → `Token`, responses 401, 403, 503, 429 documented.

- [ ] **Step 1: Write the failing tests** (API, `client` + `bot_configured` + a linked user via `telegram_accounts`)
  - `test_linked_user_signs_in`: 200, and `GET /api/v1/users/me` with the token gives that user's email.
  - `test_forged_signature_gets_401`: body with a forged hash → 401, `error.code == "invalid_init_data"`, no token in the body.
  - `test_not_linked_gets_403`: signed initData of Telegram id 555 that no one linked → 403, `error.code == "telegram_not_linked"`.
  - `test_unlinked_after_logout_all_gets_403`: link, `POST /auth/logout-all`, then sign in → 403.
  - `test_bot_not_configured_gets_503` (no `bot_configured`).
  - `test_huge_init_data_gets_422`: 4097 characters → 422.
  - `test_telegram_login_is_rate_limited`: `RATE_LIMIT_ENABLED=True`, `RATE_LIMIT_LOGIN_PER_IP=1`: second attempt → 429.
- [ ] **Step 2: Run, expect FAIL** — 404 / 405 for the route.
- [ ] **Step 3: Implement** `telegram_login` (check with `settings.TELEGRAM_BOT_TOKEN` and `datetime.now(UTC)`, look up the link, load the user, `create_access_token(user.id, user.token_version)`) and the route (503 if `not settings.telegram_enabled`; `rate_limit.hit((login_per_ip(), client_ip))`; `InvalidInitData` → `ApiError(401, "Telegram sign-in data is invalid or expired", code="invalid_init_data")`; `TelegramNotLinked` → `ApiError(403, "This Telegram account is not linked to TaskFlow. Link it in Settings → Telegram.", code="telegram_not_linked")`). Regenerate the OpenAPI file and the TS types.
- [ ] **Step 4: Run, expect PASS** — `pytest tests/test_telegram_login.py tests/test_api_v1.py -q`, then the whole suite; `ruff check .`, `ruff format --check .`, `mypy` if the repo runs it; `cd frontend && npx tsc -b`.
- [ ] **Step 5: Commit** — `Auth: the Mini App signs in with Telegram initData (#204)`.
