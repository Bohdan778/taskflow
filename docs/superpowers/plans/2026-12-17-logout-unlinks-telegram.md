# Ending sessions disconnects Telegram and Google Calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Log out of all devices" and a password change also take away what a stolen token could have set up beforehand: the linked Telegram chat, unfinished Telegram link tokens, and the connected Google Calendar (#313).

**Architecture:** `auth.service` ends sessions as now (token version, #237) and, in the same transaction, calls `telegram.service.unlink` (which now also deletes the user's unfinished `TelegramLinkToken`s) and `integrations.service.forget_google` (the part of `disconnect_google` that deletes the integration and its sync jobs, without committing). After the router commits, `auth.service.give_up_google` revokes TaskFlow's access at Google, as `disconnect_google` does: the access is forgotten whatever Google answers. The Settings card and dialog say that both are disconnected.

**Tech Stack:** FastAPI, async SQLAlchemy, pytest (+ `tests/google_fake.py`), React + Vitest.

**Spec:** issue #313. Decision on the open question (Artem, 2026-12-17): disconnect Google Calendar too. Sync is one-way to the connected Google account (`integrations/sync.py`), so a stolen token could connect the thief's own Google account and receive the victim's schedule.

## Global Constraints

- Business logic in `app/modules/<name>/service.py`; routers only HTTP. `auth.service` commits nothing; the router commits.
- A request whose session was ended meanwhile (`SessionEnded`) changes nothing: no unlink, no disconnect.
- Google's answer never decides the outcome: the integration is forgotten even if revoking fails (as `disconnect_google`).
- Other users' Telegram and Google stay as they are.
- No schema change.

## Review Focus

1. A link that finishes at the same time as "log out everywhere" must not survive it: tokens are deleted before the account, in one transaction (a concurrent `link_account` either finds no token or commits a link that the later DELETE sees).
2. `SessionEnded` (two logouts at once) leaves Telegram and Google connected and revokes nothing.
3. Google down or a refresh token that no longer decrypts: logout and password change still succeed (204 / 200).
4. A Google account still connected by another user is not revoked (`_give_up` already checks; the split must keep it).
5. The existing "Disconnect" buttons behave as before, except that Telegram's also drops an unfinished link token.

---

### Task 1: Backend

**Files:**
- Modify: `app/modules/telegram/service.py` (`unlink`)
- Modify: `app/modules/integrations/service.py` (split `disconnect_google`)
- Modify: `app/modules/auth/service.py`, `app/modules/auth/router.py`
- Test: `tests/test_password_change.py`, `tests/test_telegram.py`

**Interfaces:**
- Produces:
  - `telegram.service.unlink(session, user_id) -> None`: deletes the user's `TelegramLinkToken` rows, then the `TelegramAccount`. Does not commit.
  - `integrations.service.GoogleAccess`: frozen dataclass `(account_id: str, encrypted_refresh_token: str)`.
  - `integrations.service.forget_google(session, user_id) -> GoogleAccess | None`: delete the integration and `sync.forget_jobs`; no commit.
  - `integrations.service.give_up_google(session, user_id, access: GoogleAccess) -> None`: the current `_give_up` (commits, revokes unless still connected).
  - `disconnect_google` = `forget_google`, commit, `give_up_google` if any: same behaviour as now.
  - `auth.service.change_password(...) -> tuple[str, GoogleAccess | None]`, `auth.service.logout_everywhere(...) -> GoogleAccess | None`, `auth.service.give_up_google(session, user_id, access | None) -> None` (no-op on None). The router commits, then calls `give_up_google`.

- [ ] **Step 1: Failing tests** in `tests/test_password_change.py`, parametrized over both actions (`logout-all`, `change-password`) where it says "both":
  - `test_ending_sessions_unlinks_telegram` (both): user linked (via `telegram.service.link_account` with a token from `create_link_token`); after the action `linked_user_id(telegram_user_id)` is None and `GET /api/v1/telegram` (new login) says not linked.
  - `test_ending_sessions_voids_an_unfinished_link_token` (both): a token from `create_link_token`; after the action `link_account` with it returns the invalid outcome and no account exists.
  - `test_the_bot_no_longer_answers_the_unlinked_chat`: after logout-all, `/today` from that Telegram user gets the bot's not-linked reply (with the helpers of `tests/test_telegram_commands.py`).
  - `test_ending_sessions_disconnects_google_and_revokes` (both, `fake` fixture): connected Google; afterwards no `integrations` row, no `calendar_sync_jobs` for the user, `fake.revoked` holds the refresh token.
  - `test_ending_sessions_works_when_google_is_down` (both): fake answers revoke with 5xx; action succeeds, integration gone, log has "not revoked".
  - `test_ending_sessions_leaves_other_users_connected`: other user's Telegram and Google stay.
  - `test_a_session_ended_meanwhile_unlinks_nothing`: as the existing `test_a_change_from_a_session_ended_meanwhile_changes_nothing` (token of an older version); Telegram stays linked, Google connected, nothing revoked.
  - In `tests/test_telegram.py`: `test_unlink_also_voids_an_unfinished_link_token`.

- [ ] **Step 2: Run them** — `pytest tests/test_password_change.py tests/test_telegram.py -q`
  Expected: the new tests FAIL (Telegram still linked, integration still there), the old ones pass.

- [ ] **Step 3: Implement** the Interfaces above. In `_new_token_version`'s callers: raise the version first (SessionEnded aborts before anything else), then `unlink`, then `forget_google`. Update the module and function docstrings (#313).

- [ ] **Step 4: Run** — `pytest tests/test_password_change.py tests/test_telegram.py tests/test_google_calendar.py tests/test_google_calendar_sync.py -q`
  Expected: all pass (the Google tests show the split kept `disconnect_google`).

- [ ] **Step 5: Commit** — `git commit -m "Auth: logging out everywhere and a password change disconnect Telegram and Google Calendar (#313)"`

### Task 2: Settings texts and README

**Files:**
- Modify: `frontend/src/features/settings/security-card.tsx`, `security-card.test.tsx`
- Modify: `README.md` (where #237's password change and "log out everywhere" are described, if it says Telegram/Google stay)

- [ ] **Step 1: Failing tests** in `security-card.test.tsx`: the card says "Changing the password logs you out on every other device and disconnects Telegram and Google Calendar."; the dialog "Log out of all devices?" says "… Telegram and Google Calendar will be disconnected. …". The card no longer says "stay connected".
- [ ] **Step 2: Run** — `npx vitest run src/features/settings/security-card.test.tsx` (in `frontend/`). Expected: FAIL on the texts.
- [ ] **Step 3: Change the texts** (one `CardDescription` instead of two; the dialog description).
- [ ] **Step 4: Run** the same test, then `npm run lint`, `npx tsc -b`. Expected: pass.
- [ ] **Step 5: Commit** — `git commit -m "Settings: say that ending sessions disconnects Telegram and Google Calendar (#313)"`

The OpenAPI contract does not change (same paths and bodies); the CI `openapi.json` diff check confirms it.
