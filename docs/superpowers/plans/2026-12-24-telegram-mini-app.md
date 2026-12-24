# Telegram Mini App: the site's part — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** TaskFlow opened inside Telegram signs in by itself, looks like part of Telegram and is comfortable on a phone; the bot shows its menu button as soon as the site has an HTTPS address.

**Architecture:** Telegram passes the sign-in data and its colours in the URL fragment. A small module of our own reads them before the app starts, removes them from the address and talks to Telegram's webview. `GuestOnly` shows a Mini App sign-in instead of the login form; `ThemeProvider` follows Telegram. The server's sign-in (`POST /auth/telegram`, #382) is not changed.

**Tech Stack:** React 19, React Router, TanStack Query, Tailwind, vitest, Playwright; aiogram 3.34 for the menu button.

**Spec:** GitHub issue #204; ideas in #199.

## Global Constraints

- The Content-Security-Policy stays as it is: no script from telegram.org.
- initData never goes into logs, the address bar after start, router state or error messages.
- Outside Telegram nothing changes: login, register, theme and layout with a mouse.
- UI texts in English, README in Ukrainian. Text contrast at least 4.5:1, touch targets at least 44 px.
- Settings only through `app/core/config.py`. No API or schema change.
- `frontend/src/features/canvas` and `e2e/canvas.e2e.ts` are not touched.
- Commits without `Co-Authored-By`. The PR says `Refs #204`, not `Closes`: the issue stays open until the check in Telegram over HTTPS (#244).

## Decisions (rulings, for review)

1. **Our own bridge (one small module) instead of `telegram-web-app.js`.** The official script would need `telegram.org` in the CSP and could read the access token. We need little of it: the fragment, `web_app_ready`, `web_app_expand`, `web_app_setup_swipe_behavior`, `web_app_open_link`, `theme_changed`. *Cost if wrong: Telegram documents the script, not this protocol, so a change there could need a fix here.*
2. **Not in the browser version, web.telegram.org.** It opens Mini Apps in a frame, and the site forbids being framed (`frame-ancestors 'none'`), which protects from clickjacking. The phone and desktop apps do not use a frame. *Alternative: allow `https://web.telegram.org` in the Caddyfile.*
3. **Sign-in data counts only inside Telegram's webview** (`window.TelegramWebviewProxy`, or `window.external.notify`). Otherwise a link with a stranger's own valid data would log a visitor of the ordinary site into the stranger's account.
4. **A saved session is reused only by the same Telegram account.** Telegram accounts on one phone can share the storage. The Telegram user id is saved next to the token; another id, or none, drops the saved token and signs in again. So a user with two-step login is not asked for a code at each opening.
5. **No password, Google or passkey form inside Telegram.** An unlinked Telegram sees how to connect it (issue #204 asks for this), with a button that opens Settings in the browser.
6. **After Log out the app does not sign in by itself**: it shows a Log in button. After an expired session it does, once per page load.
7. **Theme: light or dark, and the page and card backgrounds, come from Telegram; text and the teal accent stay ours.** Telegram's own button colours give 3.7–4.1:1 and its hint colour 2.9:1, under the 4.5:1 we keep. Ours give 4.75:1 or more on the usual Telegram backgrounds of iOS, Android and Desktop. With an unusual theme that would break this, the backgrounds stay ours too.
8. **Layout: only touch targets change.** Measured at 320 and 360 px: Tasks and Habits do not scroll sideways, but their buttons are 24–28 px high. The dashboard is measured in Task 5. Targets grow for touch only (`pointer-coarse:`), so the desktop looks the same, and phones get it in the ordinary browser too.
9. **The menu button's code is in this PR.** The bot sets it at start only when `APP_URL` is `https://`; otherwise it restores Telegram's default. The server then needs no more code.
10. **Not in this PR:** connecting Google (Google refuses sign-in in embedded browsers) and downloading attachments inside Telegram. Both need a real Telegram to check: a separate issue, linked from the PR.

## Review Focus

1. The page is reloaded inside Telegram, when the fragment is already gone → still the Mini App, still signed in.
2. The app was open for more than an hour and the session ended → "open it again from the bot", not an endless retry.
3. The storage is blocked, or the fragment is malformed → no crash; without usable data, the ordinary site.
4. Two-step login: the code expires or the user goes back → a Log in button, not a new request each time.
5. Telegram switches its theme while the app is open → the app follows; the theme chosen for the ordinary site is not overwritten.

---

### Task 1: Reading the launch and talking to Telegram

**Files:** create `frontend/src/lib/telegram/mini-app.ts`, `mini-app.test.ts`; modify `frontend/src/main.tsx`, `frontend/src/lib/auth/token-store.ts` (only if a helper is needed).

**Interfaces — produces:**
- `type ThemeParams = Record<string, string>` (only `#rrggbb` values are kept, lower case).
- `type MiniApp = { initData: string; userId: number | null; version: string }`.
- `startMiniApp(): void`: called in `main.tsx` before `bootstrap`. Reads `tgWebAppData`, `tgWebAppThemeParams`, `tgWebAppVersion` from the fragment, else from `sessionStorage["taskflow.telegramLaunch"]`; saves them there; removes every `tgWebApp*` parameter from the address with `history.replaceState`, keeping path, query and any other fragment; applies decision 4; sends `web_app_ready`, `web_app_expand` and, from version 7.7, `web_app_setup_swipe_behavior` `{allow_vertical_swipe: false}` (dragging a task down must not close the app).
- `getMiniApp(): MiniApp | null`; `rememberMiniAppUser(): void` (`localStorage["taskflow.telegramUser"]`); `openInBrowser(url: string): void` (`web_app_open_link`).
- `telegramTheme: { subscribe(listener): () => void; get(): ThemeParams | null }`, updated by `theme_changed`. Telegram calls `window.Telegram.WebView.receiveEvent(type, data)`, `window.TelegramGameProxy.receiveEvent` or `window.TelegramGameProxy_receiveEvent`: all three are set.
- `resetMiniAppForTests(): void`.

- [ ] Write `mini-app.test.ts`:
  - `reads the launch and cleans the address`: `/tasks?x=1#tgWebAppData=…&tgWebAppVersion=8.0` → `getMiniApp()` has the exact initData, `location` is `/tasks?x=1`.
  - `keeps another fragment`: `#token=abc` alone is untouched and `getMiniApp()` is null.
  - `is not a Mini App outside Telegram's webview`: the same fragment without a bridge → null, a saved token stays, the address is still cleaned.
  - `survives a reload`: a second start with no fragment → the same launch.
  - `drops another Telegram account's session` (saved id 1, launch id 2) and `drops a session of unknown origin` (no saved id); `keeps the session of the same account`.
  - `works with blocked storage` and `ignores malformed data` (`tgWebAppData` without `user`, broken `%`, theme that is not JSON).
  - `tells Telegram it is ready`: the exact events; no swipe event at version 7.6.
  - `follows theme_changed` through each of the three receivers; `keeps only hex colours`.
- [ ] Run `npx vitest run src/lib/telegram`: FAIL (no module). Implement; PASS.
- [ ] Commit `Mini App: read Telegram's launch data and talk to its webview (#204)`.

### Task 2: Signing in

**Files:** create `frontend/src/features/auth/mini-app-login.tsx`, `mini-app-login.test.tsx`; modify `frontend/src/features/auth/guest-only.tsx`.

**Interfaces — consumes:** `getMiniApp`, `rememberMiniAppUser`, `openInBrowser`; `MfaStep`, `AuthCard`, `tokenStore`, `useSession().endedBy`.
**Produces:** `MiniAppLogin()`; `GuestOnly` renders it instead of its `Outlet` when `getMiniApp()` is not null. On a token: `rememberMiniAppUser()`, then `tokenStore.setToken`; `GuestOnly` sends the user on, as now.

| Case | Screen |
|---|---|
| waiting | "Signing in with Telegram…" |
| `mfa_required` | `MfaStep` with `telegram={false}` (the server refuses Telegram as the second step here) |
| 403 `telegram_not_linked` | title "Connect Telegram to TaskFlow"; "Open TaskFlow in your browser, go to Settings → Telegram and choose Connect Telegram. Then come back here."; buttons "Open Settings in the browser", "Try again" |
| 401 `invalid_init_data` | "This sign-in has expired. Close TaskFlow and open it again from the bot." |
| 429, 503, no network | `formErrorFrom(error)` and "Try again" |
| logged out, or back from the code | "You are logged out." and "Log in" |

- [ ] Write the tests with `stubApi` and `renderApp`:
  - `signs in and opens the page that was asked for` (`/tasks`), with body `{init_data}` equal to the launch's, and **one** request under `strict: true`.
  - `asks for the two-step code` and offers no "Confirm in Telegram"; `going back does not sign in again by itself`.
  - one test for each other row of the table; "Open Settings in the browser" sends `web_app_open_link` with `<origin>/settings`.
  - `stays logged out after Log out`; `signs in again once after the session expired`, and a second expiry shows the button.
  - `shows the ordinary login form outside Telegram`.
- [ ] Run: FAIL. Implement; run with `login-page.test.tsx session.test.tsx mfa-step.test.tsx`: PASS.
- [ ] Commit `Mini App: sign in with Telegram, and explain how to connect it (#204)`.

### Task 3: Telegram's theme

**Files:** create `frontend/src/lib/telegram/theme.ts`, `theme.test.ts`; modify `frontend/public/theme-init.js`, `frontend/src/components/theme-provider.tsx`, `frontend/src/app/user-menu.tsx` and their tests.

**Interfaces — produces:**
- `telegramScheme(params: ThemeParams): "light" | "dark" | null`: from `bg_color`, by Telegram's own rule: `sqrt(0.299r² + 0.587g² + 0.114b²) < 120` is dark; null without `bg_color`.
- `telegramSurfaces(params): Record<string, string>`: `--background` = `secondary_bg_color ?? bg_color`; `--card`, `--popover`, `--sidebar` = `section_bg_color ?? bg_color`. Empty when our foreground, muted-foreground or primary has less than 4.5:1 on any of them. Our colours are constants here: light `#0f172a`, `#5b6b7f`, `#0f766e`; dark `#f1f5f9`, `#94a3b8`, `#2dd4bf`.
- `useTheme()` also returns `fromTelegram: boolean`.

- [ ] Tests: the scheme on both sides of 120; surfaces for iOS light (`#ffffff`/`#efeff4`) and Desktop dark (`#17212b`/`#232e3c`); `{}` for `bg_color: "#777777"`; the constants match `index.css` (as `theme-contrast.test.ts` reads it). `theme-init.js`: Telegram's dark theme wins over a stored light one, from the fragment and from sessionStorage; broken JSON falls back. Provider: follows `theme_changed`, removes stale surfaces, leaves `localStorage.theme` alone. User menu: no Theme group in Telegram, unchanged outside it.
- [ ] Run: FAIL. Implement; run with `src/app/theme-init.test.ts src/components/theme-provider.test.tsx src/app`: PASS.
- [ ] Commit `Mini App: light or dark and the backgrounds follow Telegram (#204)`.

### Task 4: The bot's menu button

**Files:** modify `app/modules/telegram/bot.py`, `app/bot.py`; test `tests/test_telegram_commands.py` (beside the tests of `publish_commands`).

**Interfaces — produces:** `async def publish_menu_button(bot: Bot) -> None`: with an `https://` `settings.APP_URL`, `set_chat_menu_button(menu_button=MenuButtonWebApp(text="TaskFlow", web_app=WebAppInfo(url=settings.APP_URL)))`, otherwise `MenuButtonDefault()`. `TelegramAPIError` is logged, not raised. Called in `main()` after `publish_description`.

- [ ] Tests: https → the web app button with that URL; `http://localhost:5173` → the default; an API error does not stop the bot.
- [ ] Run: FAIL. Implement; PASS.
- [ ] Commit `Bot: the menu button opens TaskFlow when the site is on HTTPS (#204)`.

### Task 5: Phone layout, checked in a browser

**Files:** create `frontend/e2e/mini-app.e2e.ts`; modify the components it finds too small: `frontend/src/features/tasks/` (view switch, priority and Overdue filters, project select, drag handle, card menu, Add task), `frontend/src/features/habits/` (tabs), and the dashboard if needed.

- [ ] Write the e2e test: viewport 360×640, `hasTouch: true`, `colorScheme: "light"`, no storage state; an init script adds `window.TelegramWebviewProxy = { postEvent() {} }`; `**/api/v1/auth/telegram` is answered with a real token from `token()` (CI has no bot). One task with a 60-character name without spaces and one habit are made through the API.
  - `/tasks#tgWebAppData=…&tgWebAppThemeParams=<Desktop dark>` → the Tasks page, no `tgWebApp` in the address, the `dark` class.
  - On `/`, `/tasks`, `/habits` at 320 and 360 px: `scrollWidth <= innerWidth`; every visible `main` button, tab, select and checkbox has a hit area of at least 44×44 px. Links inside text are exempt.
  - `snap()` of the three pages.
- [ ] Run it against a local build and the local test database, never Neon: FAIL on the target sizes.
- [ ] Enlarge the targets with `pointer-coarse:` classes; a drag handle may grow by a pseudo-element, so the card keeps its shape. PASS; look at the screenshots in both themes and at 1440 px, where nothing changed.
- [ ] Commit `Phone: touch targets of 44 px on the dashboard, tasks and habits (#204)`.

### Task 6: Documentation and the whole check

**Files:** `README.md` (new section «Mini App» beside «Двокроковий вхід»), `PLAN.md` (T5).

- [ ] README: how it opens and signs in, what an unlinked user sees, theme, why not web.telegram.org, `APP_URL` on HTTPS, how to check without Telegram (the e2e test). PLAN: T5 — the site's part is done, left: HTTPS (#244) and the check in Telegram on iOS, Android and Desktop.
- [ ] In parallel: `npx vitest run`; `npx tsc -b`, `npm run lint`, `npm run format:check`, `npm run build` with `npm run check:chunks`; backend `pytest`, `ruff check .`, `ruff format --check .`, `mypy app`. All green.
- [ ] Commit `Docs: the Mini App (#204)`.
- [ ] One review of the whole branch by a fresh reviewer; then the PR, by the rules of `CLAUDE.md`.

## What stays open in #204 after this PR

- A server with HTTPS (#244).
- A check in real Telegram: the button, signing in, the theme, dragging a task, the keyboard over the code field.
