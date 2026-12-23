# Password for linking Telegram Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A stolen session token alone can no longer link a stranger's Telegram, and the owner gets an email whenever a Telegram is linked.

**Architecture:** `POST /telegram/link-token` takes the password in its body and checks it before it makes the token. The email is queued by `link_account`, in the transaction that links the account, so it runs in the bot process. The card in Settings gets a password step before the link.

**Tech Stack:** FastAPI, async SQLAlchemy, aiogram 3.34, React + TanStack Query, pytest, vitest.

**Spec:** GitHub issue #401.

## Global Constraints

- SQL and business logic in `service.py`, routers thin. Settings only through `app/core/config.py`.
- Service functions do not commit; the caller does.
- No schema change: `notifications.type` is `String(50)` and holds the new kind.
- UI, email and bot texts in English, README in Ukrainian.
- The password never goes into logs, URLs or error messages.
- `frontend/openapi.json` and `frontend/src/lib/api/schema.d.ts` are regenerated; CI diffs both.
- `frontend/src/features/canvas` and `e2e/canvas.e2e.ts` are not touched.
- Commits without `Co-Authored-By`; the PR says `Closes #401`.

## Decisions (rulings, for review)

1. **Users without a password (Google only) set one first:** `409 no_password`, and the card says where. Two-step login already works this way. Someone holding only their token could set a password and then link, but the owner gets two emails: "A password was set" and the new one. *Alternative: confirm with a fresh Google sign-in; a new flow, much more work.*
2. **Only the password, no two-step code instead.** The linked Telegram signs in without the password, so the password is what must be proven. Everyone with two-step login has one.
3. **Wrong tries share the limit of the password change** (`password_change_per_user`, 5 by default), as in the two-step settings; the right password clears it.
4. **The email goes out for every link**, also when it replaces the user's own Telegram or moves one from another account; it goes to the account that gained the link. Only to a confirmed address, as for a passkey.
5. **The email does not name the Telegram username:** its owner chooses it, so a stranger could put text of their own in our email. Settings shows it.
6. **Existing links keep working.** A link token made just before the deploy also works until it expires (10 minutes by default). A Settings page open during the deploy gets a 422 on Connect until it is reloaded.
7. **The dev compose bot needs `SMTP_HOST`:** `queue` stores nothing without it, and the bot service has none (production's has). It is set to `mailpit` only when `.env` sets `SMTP_HOST`, the rule the API follows.

## Review Focus

1. The password is changed, or every session ended, while the link is being made → 401, no token.
2. The link is made with the right password, but `/start` never comes or the token has expired → no email.
3. The emails are off (`SMTP_HOST` empty) → linking works as before.
4. The link expires on the page → Connect asks for the password again, and the old one is not kept in the page.
5. Sign-in methods fail to load → Connect still opens the password step, and the server's 409 is shown as text.

---

### Task 1: The password before the link

**Files:** modify `app/modules/telegram/service.py`, `router.py`, `schemas.py`; test `tests/test_telegram.py`.

**Interfaces — produces:**
- `schemas.TelegramLinkRequest(BaseModel)`: `password: GivenPassword`.
- `service.WrongPassword`, `service.NoPassword` (`ValueError`; own classes, since `auth.service` and `mfa.service` import this module).
- `service.start_link(session, user: User, password: str) -> tuple[str, datetime]`: raises `NoPassword`, `WrongPassword` or `SessionEnded`, then calls `create_link_token(session, user.id, token_version=user.token_version)`, whose signature stays: tests in four files use it.
- Route order: 503 without a bot, `rate_limit.hit`, `start_link`, commit, `rate_limit.clear`. Errors: `400 wrong_password` "The password is incorrect", `409 no_password` "Set a password first", 401 as now, `429`; all in `responses`.

- [ ] Send the password in the existing API tests, and add to `tests/test_telegram.py`:
  - `test_link_token_needs_the_password`: no body → 422; wrong password → 400 `wrong_password`; `telegram_link_tokens` is empty after both.
  - `test_a_wrong_password_keeps_the_earlier_link`: a token made before still links.
  - `test_a_user_without_a_password_sets_one_first`: `password_hash` NULL → 409 `no_password`, no token.
  - `test_link_token_password_tries_are_limited`: with the limit at 2, two wrong → 400, then the right one → 429; the same limit stops `POST /auth/change-password`.
  - `test_the_right_password_clears_the_limit`: limit 2; wrong, right, wrong, right → 400, 201, 400, 201.
  - `test_no_link_when_sessions_end_meanwhile`: `start_link` with a `User` whose `token_version` is behind the row → `SessionEnded`, no token.
- [ ] Run `pytest tests/test_telegram.py`: the new tests FAIL (201 instead of the errors, no `start_link`).
- [ ] Implement; rerun with `tests/test_password_change.py tests/test_telegram_commands.py tests/test_telegram_habits.py`: PASS.
- [ ] Commit.

### Task 2: The email to the owner

**Files:** modify `app/modules/mail/messages.py`, `app/modules/mail/service.py` (`_SEND_WITHIN`, 1 day), `app/modules/telegram/service.py` (`link_account`), `docker-compose.yml` (bot); test `tests/test_telegram.py`.

**Interfaces — produces:** `MailKind.TELEGRAM_LINKED = "email.telegram_linked"`. `link_account` keeps its signature and result. It imports `mail.service` inside the function: at the top it would be a cycle (`mail.service` → `notifications` → `telegram.bot` → `telegram.service`).

Subject: `Telegram was connected to your TaskFlow account`. Body, after "Hi,":

> A Telegram account can now sign in to your TaskFlow account, without the password, and use it through the TaskFlow bot. You can see which one in Settings, under Telegram.
>
> If it was you, there is nothing to do. If not, set a new password at once with Forgot password on the login page: {APP_URL}/forgot-password
> Setting it logs out every device and disconnects Telegram.

- [ ] Tests (fixture `mail_server`, address confirmed by SQL as in `tests/test_passkeys.py`):
  - `test_the_owner_hears_of_a_linked_telegram`: one `email.telegram_linked` row for the user after `link_account`, none after `create_link_token` alone.
  - `test_the_owner_hears_of_a_replaced_telegram`: linking 888 over 777 → a second row.
  - `test_a_moved_telegram_tells_its_new_account`: a row for the new account, none for the old one.
  - `test_an_unconfirmed_address_hears_nothing`, `test_an_expired_link_sends_nothing`: no rows.
  - `test_linking_works_without_emails`: `SMTP_HOST` unset → `LINKED`, no rows.
  - `test_the_telegram_email_says_how_to_undo_it`: `build(MailKind.TELEGRAM_LINKED, …)` has the subject, `/forgot-password` and "disconnects Telegram".
- [ ] Run `pytest tests/test_telegram.py`: FAIL (no such kind).
- [ ] Implement. In compose, bot service: `SMTP_HOST: ${SMTP_HOST:+mailpit}`, with a comment saying why.
- [ ] Rerun with the repo's mail tests: PASS. `python -c "import app.bot, app.main, app.worker"` imports without a cycle. `docker compose --profile telegram config` shows the bot's `SMTP_HOST` empty, and `mailpit` with `SMTP_HOST=localhost`.
- [ ] Commit.

### Task 3: The password step in the card

**Files:** create `frontend/src/features/settings/confirm-password-form.tsx`; modify `two-factor-card.tsx` (its `PasswordStep` uses the form), `telegram-card.tsx`, `telegram-api.ts`, `frontend/openapi.json`, `schema.d.ts`; test `telegram-card.test.tsx`.

**Interfaces — produces:**
- `ConfirmPasswordForm<T>({ id, confirm, submitLabel, onConfirmed, onCancel })`, `confirm: UseMutationResult<T, Error, string>`: the form of today's `PasswordStep`, moved: autofocus, `current-password`, "Enter your password.", `wrong_password` under the field as "This is not your password.", other errors above it, Cancel.
- `useCreateTelegramLink()`: mutation variable `password: string`, sent as the body.

**Behaviour:** Connect Telegram opens the form with the button **Get link**; the answer replaces it with Open Telegram, as today. The lifetime counts from when the form was sent. Cancel returns to Connect Telegram, with focus on it. When `useSignInMethods().data?.password === false`, this text stands in place of the button: "Your account has no password yet. The Telegram you connect can sign in without it, so set one under Sign-in methods first."

- [ ] Regenerate `openapi.json` and `schema.d.ts`.
- [ ] Update the card's tests to enter the password, and add:
  - `asks for the password before making a link`: no POST after Connect; after submitting, the body is `{ password }` and Open Telegram shows.
  - `says when the password is wrong`: 400 → the text under the field, still on the form.
  - `asks a user without a password to set one`: the text, no Connect button.
  - `still asks when sign-in methods fail to load`: 500 there, then 409 on submit → "Set a password first" shows.
  - `goes back on Cancel`: Connect Telegram has focus, no POST.
  - `asks again, with an empty field, once the link has expired`.
- [ ] Run `npx vitest run src/features/settings/telegram-card.test.tsx`: the new tests FAIL.
- [ ] Implement; rerun with `two-factor-card.test.tsx`, which passes unchanged. `npx tsc -b`, lint: clean.
- [ ] Look at the form, the wrong password and the no-password text in a browser (`playwright-cli`, mocked API), light and dark, at 375 px too.
- [ ] Commit.

### Task 4: README and the whole check

- [ ] README: «Прив'язка» (password, limit, errors, users without a password, email), the list of emails in «Пошта», and that the bot process needs `SMTP_HOST` too.
- [ ] Full backend run, `ruff check .`, `ruff format --check .`, `mypy app`, full vitest, `npx tsc -b`, `npm run build`: all pass.
- [ ] Commit. Final review by one fresh reviewer, then the PR on the user's word.
