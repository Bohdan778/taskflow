# Login approval in Telegram Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user with two-step login on and Telegram linked can finish a password login by answering a message from the bot instead of typing a code.

**Architecture:** The login page asks for the message (`POST /auth/mfa/telegram`); the API stores a request row, commits, and sends the message to Telegram itself. The bot process records the answer in that row. The page polls `POST /auth/mfa/telegram/status` with its `mfa_token`, and the poll that finds the approval uses the pending login up and returns the access token. The bot never sees or makes a token.

**Tech Stack:** FastAPI, async SQLAlchemy, Alembic, aiogram 3.34, React + TanStack Query, pytest, vitest.

**Spec:** GitHub issue #391 (second part of #210).

## Global Constraints

- SQL and business logic in `app/modules/mfa/service.py`; routers and bot handlers thin. Settings only through `app/core/config.py`.
- Service functions do not commit; the caller does (as in the rest of `mfa/service.py`).
- Schema only through Alembic; NOT NULL on a table with data in three steps (nullable, backfill, NOT NULL).
- Bot and UI texts in English, README in Ukrainian.
- `mfa_token`, the bot token and the number never go into logs, URLs or error messages. An aiogram error's `.original` holds the token: log the class name only, raise `from None`.
- The authenticator app and backup codes keep working as they do, also while a Telegram request waits.
- `frontend/openapi.json` and `frontend/src/lib/api/schema.d.ts` are regenerated; CI diffs both.
- Commits without `Co-Authored-By`; the PR says `Closes #391`.

## Decisions (rulings, for review)

1. **The page learns the answer by polling**, every 2 s, with `mfa_token` in the body. No WebSocket or SSE: nothing else here uses them, and a login waits 5 minutes at most. The login finishes only for the browser that holds this `mfa_token`. Polls are not counted in the login limit (150 polls would use it up); the token is 256 random bits, so there is nothing to guess.
2. **The message goes out only when the user presses "Confirm in Telegram"**, not after every right password. Most logins use the app, and an unasked-for message each time teaches people to tap without reading.
3. **Three numbers instead of [Yes].** The page shows a two-digit number; the message has three number buttons and **No, it's not me**. With a plain [Yes], someone who knows the password and logs in at the same moment as the owner gets the owner's tap. With numbers, the owner taps the one on their own screen, which is wrong for the other login. The right number is the issue's «Так»; a wrong one cancels the login, as «Ні» does. *This departs from the wording of the issue. Alternative: plain [Yes] [No], simpler, and open to that attack.*
4. **At most 3 messages per user in 15 minutes and 10 in 24 hours**, counted in the database over all their logins, so the limit holds without Redis. One message per pending login. Over the limit: 429; codes still work.
5. **Password logins only.** A Mini App login (`POST /auth/telegram`) has Telegram as its first factor; confirming it there would make one factor of two. `two_factor_logins` records how the login began, and the server refuses, not only the page.
6. **The API sends the message directly**, not through the notifications queue: dispatch runs every 15 s, and the page should know at once that Telegram did not take it (503, use a code). 10 s timeout, no retry.
7. **Answering is not guessing:** the wrong-code lock (`FAILURES_MAX`) does not stop an approval, so an attacker's wrong codes cannot lock out an owner who has Telegram.
8. **Link in the "No" answer:** `APP_URL/forgot-password` when emails are on and the address is confirmed (otherwise no reset email would come), else `APP_URL/settings`. Sessions are not ended.
9. **Accepted risk:** linking Telegram in Settings takes only a session token (#313). Whoever has a token *and* the password could link their own Telegram and pass the second step later. They can already turn two-step login off with the same two things, though that sends the owner an email. Not changed here; a separate issue can require the password for linking.

## Review Focus

1. The tap comes from a Telegram unlinked, or moved to another account, since the message → nothing is approved.
2. The code is typed while a request waits, then the number is tapped → the tap says the request is over; one login only.
3. The password is changed, or two-step login turned off, between tap and poll → no token.
4. Two polls at once after the tap (two tabs, a retry) → one token, the other `mfa_login_expired`.
5. Telegram is down or the user blocked the bot → a clear message on the page and the code field still works.

---

### Task 1: Table, column and models

**Files:** create `migrations/versions/a2c4e6b8d0f3_telegram_login_requests.py` (`down_revision = "f1b3d5a7c9e2"`; check `alembic heads` first); modify `app/modules/mfa/models.py`, `app/modules/mfa/service.py`, `app/modules/auth/service.py`; test `tests/test_mfa_telegram.py` (new).

**Interfaces — produces:**
- `TwoFactorLogin.by_password: Mapped[bool]`, `server_default false`. Three steps in the migration: nullable, backfill `false`, NOT NULL with the default. The default keeps API code from before the deploy working.
- `class TelegramLoginRequest(Base)`, table `two_factor_telegram_requests`: `id` int PK; `user_id` FK users CASCADE; `login_hash` String(64) unique (no FK: the row outlives the pending login, for the limits); `telegram_user_id` BigInteger (who it went to); `number` SmallInteger; `approved: bool | None` (None: no answer yet); `created_at` timestamptz `server_default now()`. Index `(user_id, created_at)`.
- `start_login(session, user, *, by_password: bool) -> Pending`; `auth_service.login` passes `True`, `telegram_login` passes `False`.

- [ ] Tests: `test_a_password_login_is_marked_as_one` (`by_password is True` after `/auth/login`), `test_a_mini_app_login_is_not` (`False` after `/auth/telegram`). Run: `pytest tests/test_mfa_telegram.py`, expect FAIL.
- [ ] Implement; rerun, plus `tests/test_mfa.py` and the repo's migration tests: PASS. Check `alembic upgrade head`, `downgrade -1`, `upgrade head` on the local test database.
- [ ] Commit.

### Task 2: Service — ask, answer, collect

**Files:** modify `app/modules/mfa/service.py`; test `tests/test_mfa_telegram.py`.

**Interfaces — produces:**
```python
TELEGRAM_REQUESTS_MAX = 3            # per user within FAILURES_WINDOW
TELEGRAM_REQUESTS_PER_DAY = 10

class NoTelegram(Exception): ...        # not linked, no bot, or not a password login
class AlreadyAsked(Exception): ...      # this pending login has a request
class LoginDenied(Exception): ...       # answered No, or with a wrong number

@dataclass(frozen=True)
class TelegramRequest:
    id: int
    chat_id: int
    number: int                         # 10..99
    choices: tuple[int, int, int]       # number and two others, shuffled
    expires_in: int

class TelegramAnswer(enum.StrEnum):
    APPROVED; DENIED; WRONG_NUMBER; GONE

async def telegram_offered(session, user_id: int) -> bool
async def request_telegram(session, token: str) -> TelegramRequest
async def answer_telegram(session, telegram_user_id: int, request_id: int, number: int | None) -> TelegramAnswer
async def finish_telegram_login(session, token: str) -> tuple[User, str] | None   # None: still waiting
async def password_link(session, telegram_user_id: int) -> str                    # decision 8
```
- `Pending` gains `telegram: bool` (`by_password and telegram_offered(...)`).
- Randomness from `secrets`. Lock order is that of `finish_login`: the `TwoFactor` row, then the pending login, then the request.
- `request_telegram`: raises InvalidLogin, NoTelegram, AlreadyAsked, TooManyFailures (with the wait until the oldest counted request leaves its window). Deletes the user's requests older than 24 h.
- `answer_telegram`: GONE unless the request is unanswered, was sent to this Telegram, which is still linked to that user, and its login is unexpired, on the current token version, with two-step login still on. A denial or a wrong number deletes the pending login and keeps the request with `approved=False`.
- `finish_telegram_login`: a plain read while waiting, locks only once approved; checks expiry, token version, `enabled_at` and the link again; deletes the pending login. Raises LoginDenied or InvalidLogin.

- [ ] Tests, each asserting the outcome and what is left in the database:
  - `test_the_right_number_finishes_exactly_this_login` (two pending logins, one approved: the other stays waiting)
  - `test_an_approved_login_finishes_once`, `test_two_polls_at_once_give_one_token`
  - `test_no_cancels_the_login`, `test_a_wrong_number_cancels_the_login` (then `/auth/mfa/verify` gives `mfa_login_expired`)
  - `test_a_second_tap_changes_nothing` (GONE), `test_an_expired_request_is_gone`
  - `test_another_telegram_cannot_answer`, `test_an_unlinked_telegram_cannot_answer`, `test_a_moved_telegram_cannot_answer`
  - `test_unlinking_after_the_tap_gives_no_token`, `test_a_password_change_after_the_tap_gives_no_token`, `test_turning_it_off_after_the_tap_gives_no_token`
  - `test_a_code_typed_first_ends_the_request`
  - `test_a_mini_app_login_cannot_ask` (NoTelegram)
  - `test_three_requests_in_fifteen_minutes`, `test_ten_requests_a_day` (rows aged with UPDATE), `test_requests_at_once_do_not_pass_the_limit`
  - `test_the_wrong_code_lock_does_not_stop_an_approval`
  - `test_the_password_link`, parametrized: mail on and confirmed → `/forgot-password`; mail off, or unconfirmed → `/settings`
- [ ] Run, expect FAIL; implement; run with `tests/test_mfa.py`, expect PASS; commit.

### Task 3: The bot — message and answer

**Files:** modify `app/modules/telegram/bot.py`, `app/modules/telegram/network.py` (move `make_bot` here), `app/worker.py` (import it; `tests/test_worker.py` patches `worker.make_bot`, so the name stays there); create `app/modules/telegram/login_request.py`; test `tests/test_mfa_telegram.py`.

**Interfaces:**
- Consumes: `TelegramRequest`, `answer_telegram`, `password_link`. The bot imports `mfa.service` inside `create_dispatcher`, as it does `reminders`: at the top it is an import cycle through `mail` and `notifications`.
- Produces: `login_request_reply(request_id: int, choices: Sequence[int]) -> Reply`; `async def send_login_request(request: TelegramRequest) -> None` raising `TelegramUnavailable` for any `TelegramAPIError` or timeout, always closing the bot's session.
- Callback data: `mfa:<id>:<two digits>` and `mfa:<id>:x`, regex `mfa:([1-9][0-9]{0,9}):([1-9][0-9]|x)`. An id over `INT_MAX` is GONE, not a database error.

**Copy:**
- Message: `<b>Is this you logging in to TaskFlow?</b>` / `Tap the number shown on the login page. Never tap a number someone sends you.`
- Buttons: one row of three numbers, a second row `No, it's not me`.
- APPROVED: `✅ Login confirmed. Go back to the login page.`
- DENIED: `🚫 Login cancelled. Whoever tried it knows your password. Change it now: <link>`
- WRONG_NUMBER: `🚫 That was not the number on the login page, so the login was cancelled. If you were not logging in, change your password: <link>`
- GONE: `This login request is no longer active.`

- [ ] Tests with `FakeTelegram` and `callback_update`: each answer edits the message to its copy and removes the buttons; the approved login then finishes through the service; a stranger's press changes nothing and says GONE; a forged id of `9999999999` says GONE; the message does not tell which number is right; `send_login_request` turns `TelegramForbiddenError` and `TelegramNetworkError` into `TelegramUnavailable`, with neither the token nor the number in `caplog`.
- [ ] Run, expect FAIL; implement; run with `tests/test_telegram*.py tests/test_worker.py`, expect PASS; commit.

### Task 4: API

**Files:** modify `app/modules/mfa/schemas.py`, `app/modules/mfa/router.py`, `app/modules/auth/router.py`; regenerate `frontend/openapi.json`, `frontend/src/lib/api/schema.d.ts`; test `tests/test_mfa_telegram.py`.

**Interfaces — produces:**
- `MfaRequired.telegram: bool` (offer the button).
- `POST /auth/mfa/telegram`, body `{mfa_token}` → 200 `{number, expires_in}`. Errors: 400 `mfa_login_expired`; 409 `telegram_unavailable_for_login` (NoTelegram); 409 `telegram_already_asked`; 429; 503 `telegram_unreachable`. Counts against `login_per_ip`. Commits **before** sending, so a fast tap finds the row; a failed send still counts towards the limits.
- `POST /auth/mfa/telegram/status`, body `{mfa_token}` → 200 `Token | {"status": "waiting"}`; 400 `mfa_login_denied` or `mfa_login_expired`.
- A finished login clears the email's count and remembers the address (#328), as `verify` does: one helper `_login_succeeded(user, ip)` for both.

- [ ] Tests: the whole path over HTTP (login → ask → tap through the dispatcher → status → `/users/me`); `telegram` is false without a link, without a bot and for the Mini App; every error code above; status polled 100 times is no 429; Redis failing does not lift the message limit; an unreachable Telegram gives 503 and the code still logs in.
- [ ] Run, expect FAIL; implement; expect PASS. Regenerate both files; commit.

### Task 5: Login page

**Files:** modify `frontend/src/features/auth/login-page.tsx`, `frontend/src/features/auth/mfa-step.tsx`; create `frontend/src/features/auth/telegram-approval.tsx`; test `frontend/src/features/auth/mfa-step.test.tsx`.

**Interfaces:** `<TelegramApproval token onExpired onDenied />`, rendered by `MfaStep` under the code form when `telegram` is true. `pending` in the login page becomes `{ token: string; telegram: boolean }`.

**Behaviour:** outline button `Confirm in Telegram`. Once asked, in its place, a `role="status"` region: `Tap {number} in the message from the TaskFlow bot.` with the number large, and `Waiting for your answer…`. The code field stays usable. Polling: `useQuery`, `refetchInterval: 2000`, `refetchIntervalInBackground: true` (the user is in Telegram then), `gcTime: 0`; a failed poll that is not a 400 keeps polling. Denied → login form with `This login was cancelled in Telegram.` Expired → the existing expired notice. 503 → `Telegram did not take the message. Use a code instead.`; 429 → the server's text; the button goes away after either.

- [ ] Tests: no button when `telegram` is false; nothing is sent before the press; the number is shown; the poll's token lands on the dashboard; denied and expired go back with their notices; 503 and 429 leave the code form working; a network error in one poll does not stop the next; no polls after **Back to login**.
- [ ] Run `npx vitest run src/features/auth`, expect FAIL; implement; expect PASS, then `npx tsc -b` and lint. Check in a browser with `playwright-cli` (mocked API; light, dark, 360 px). Commit.

### Task 6: README and full verification

- [ ] README «Двокроковий вхід»: replace the «окреме #391» sentence; add a **Telegram** bullet (how it works, limits, why not for the Mini App, that the bot process must run to take the answer).
- [ ] `ruff check .`, `ruff format --check .`, `mypy app`, full `pytest`, full `vitest --maxWorkers=6`, `npx tsc -b`: all clean. Commit.
- [ ] PR `Closes #391`, CI, review, threads, summary comment, as CLAUDE.md says.

## Rollout

The migration goes to the database **before** the new API and bot start: password logins of users with two-step login write the new column. Trying it live needs `CREDENTIALS_ENCRYPTION_KEY` in `.env`; tests do not.
