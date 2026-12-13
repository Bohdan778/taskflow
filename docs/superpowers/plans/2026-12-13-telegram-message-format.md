# Telegram: оформлення повідомлень бота (#200) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Усі повідомлення бота — HTML у стилі варіанта A (#200): групи, жирні назви, кнопки з назвами задач, оновлення списку на місці після «Done», гортання `/tasks`.

**Architecture:** Тексти й HTML будує `app/modules/telegram/bot.py` (як і зараз), сервіс лише дає дані (+ назви проєктів і сторінки задач). Кожна відправка явно передає `parse_mode="HTML"`; нагадування позначають це в `payload["parse_mode"]`, тож нагадування, збережені до деплою (простий текст), надсилаються як раніше.

**Tech Stack:** aiogram 3.34 (Bot API 10.5), SQLAlchemy async, pytest з `tests/telegram_fake.py`.

**Spec:** issue #200 і рішення в ньому (варіант A, англійська).

## Global Constraints

- Мова відповідей — англійська.
- Будь-який текст користувача (назви задач, подій, проєктів, текст у помилках `/add`, email) проходить через `html.escape`.
- Ліміт повідомлення — 4096 UTF-16 одиниць **видимого** тексту (без тегів, з розкодованими `&amp;`); бюджет `MAX_REPLY = 4000` лишається.
- Callback data ≤ 64 байти.
- Старі кнопки `done:<id>` (у вже надісланих списках) працюють як раніше: нове повідомлення, список не змінюється.

## Review Focus

1. Назва задачі з `<`, `&`, `<b>` — показується буквально, повідомлення не ламається (тести в Task 1 і Task 2).
2. Нагадування, збережене до деплою без `parse_mode`, з `<` у назві — надсилається простим текстом (тест у Task 4).
3. «Done» на задачі, яку вже закрили на сайті, або на останній задачі сторінки — список оновлюється, сторінка не виходить за межі (тест у Task 3).
4. Список не змінився після натискання («message is not modified») — помилка Telegram не перетворюється на «Something went wrong» (тест у Task 3).
5. Дуже довгі назви й 20 задач у `/today` — видима довжина ≤ 4000, «…and N more in TaskFlow.» замість мовчазного обрізання (тест у Task 2).

---

### Task 1: HTML-основа і групи варіанта A для `/tasks` з гортанням

**Files:**
- Modify: `app/modules/telegram/bot.py`, `app/modules/telegram/service.py`
- Test: `tests/test_telegram_commands.py`

**Interfaces:**
- Produces: `_visible_len(html: str) -> int` (UTF-16 довжина без тегів і з `html.unescape`), заміна `_tg_len` у `_fit`.
- Produces: `task_block(task: Task, now: datetime, project: str | None) -> str` — два рядки: `<b>Title</b>  ·  P1` і `<i>Home · 18:00 · #12</i>` (для Overdue — `was due 8 Dec`, Later — `14 Dec`, без дати — лише проєкт і `#id`).
- Produces: `task_groups(tasks, now, projects) -> str` — групи `<b>🔴 Overdue</b>`, `<b>📅 Today</b>`, `<b>🗓 Later</b>`, `<b>📌 No date</b>` (порожні пропускаються), блоки розділені порожнім рядком між групами.
- Produces: `done_buttons(tasks, view: str) -> list[list[InlineKeyboardButton]]` — `✓ <title до 24 символів>`, по 2 в ряд, `callback_data=f"done:{id}:{view}"`.
- Produces (service): `open_tasks(session, user_id, limit=20, offset=0)`; `project_names(session, user_id, ids: set[int]) -> dict[int, str]`.
- Produces: `tasks_reply(session, user_id, page: int = 0) -> Reply`; `TASKS_PAGE = 8`; навігація окремим рядком кнопок: `‹` (`tasks:<page-1>`), `2/3` (`noop`), `›` (`tasks:<page+1>`), лише коли сторінок більше однієї.
- `Reply` отримує поле `html: bool = True`; `answer()` у диспетчері шле `parse_mode="HTML"` для `html=True`.

- [ ] **Step 1: Failing tests:** `test_tasks_groups_overdue_today_later_and_no_date` (порядок груп і жирні назви в `SendMessage.text`, `parse_mode == "HTML"`), `test_tasks_escapes_titles` (задача `"<b>x</b> & y"` → у тексті `&lt;b&gt;x&lt;/b&gt; &amp; y`), `test_tasks_buttons_name_the_task` (кнопка `✓ Write report`, data `done:<id>:t`), `test_tasks_pages_of_eight` (10 задач → 8 на першій, кнопка `›` з `tasks:1`, `1/2`).
- [ ] **Step 2:** Запустити — падають (зараз простий текст).
- [ ] **Step 3:** Реалізувати інтерфейси вище; HELP і DONE_USAGE екранувати (`&lt;title&gt;`), приклад команди в `<code>`.
- [ ] **Step 4:** Нові тести зелені; старі тести `/tasks` оновити під новий текст.
- [ ] **Step 5:** Коміт.

### Task 2: `/today`, `/schedule`, `/add`, `/done`, вечірній підсумок і ранковий план у тому самому стилі

**Files:** `app/modules/telegram/bot.py`; Test: `tests/test_telegram_commands.py`, `tests/test_reminders.py`

**Interfaces:**
- Consumes: `task_groups`, `task_block`, `_visible_len`, `done_buttons(view="d")` з Task 1.
- `/today`: `<b>Today, Sat 13 Dec</b>`, групи Overdue / Today, далі `<b>🗓 Events</b>` з рядками `09:00–10:00  <b>Standup</b>`.
- `/schedule`: заголовок дня `<b>Mon 15 Dec</b>`, рядки подій як у `/today`.
- `/add`: `✅ Added <b>Title</b>` + другий рядок `<i>P1 · due Mon 15 Dec 18:00 · #12</i>`; помилки `/add` екрановані.
- `/done`: `✅ Done: <b>Title</b>` / `Already done: <b>Title</b>` / `Task #12 not found.`
- Вечірній підсумок: `<b>🌙 Evening summary, Sat 13 Dec</b>`, `<b>✅ Done (2)</b>` (рядки `✓ Title`), `<b>⏳ Still open (1)</b>` (блоки `task_block`), рядок про завтра курсивом.
- Ранковий план: `<b>☀️ Good morning!</b>` + текст `/today`.

- [ ] **Step 1: Failing tests:** `test_today_groups_and_events_in_html`, `test_today_long_list_fits_and_says_how_many_more` (20 задач з назвами по 200 символів → `_visible_len(text) <= 4000` і `…and N more in TaskFlow.`), `test_add_reply_escapes_the_bad_token` (`/add x 32.13` → `&quot;`/текст без сирих `<`), `test_evening_summary_in_html`.
- [ ] **Step 2:** Падають.
- [ ] **Step 3:** Реалізувати.
- [ ] **Step 4:** Зелені; оновити старі тести текстів.
- [ ] **Step 5:** Коміт.

### Task 3: «Done» оновлює список на місці; гортання

**Files:** `app/modules/telegram/bot.py`; Test: `tests/test_telegram_commands.py`

**Interfaces:**
- Callback data: `done:<id>:t:<page>` (зі сторінки `/tasks`), `done:<id>:d` (з `/today`), `tasks:<page>`, `noop`; стара `done:<id>` — як зараз.
- Після «Done»: `answerCallbackQuery("✅ Done: <title>")` (простий текст, до 200 символів), потім `editMessageText` того самого повідомлення новим списком (тієї самої сторінки, але не далі за останню). `TelegramBadRequest` «message is not modified» і `TelegramAPIError` при редагуванні — проковтнути з логом.

- [ ] **Step 1: Failing tests:** `test_done_button_edits_the_list_in_place` (після натискання є `EditMessageText` без задачі, нового `SendMessage` немає, `AnswerCallbackQuery.text` починається з `✅ Done`), `test_done_on_last_task_of_last_page_shows_the_page_before`, `test_page_buttons_edit_the_message`, `test_old_done_button_still_sends_a_message`, `test_unchanged_list_edit_error_is_not_something_wrong` (FakeTelegram відповідає на `EditMessageText` помилкою «message is not modified» → немає `SOMETHING_WRONG`).
- [ ] **Step 2:** Падають.
- [ ] **Step 3:** Реалізувати; `tests/telegram_fake.py`: `EditMessageText` повертає повідомлення.
- [ ] **Step 4:** Зелені.
- [ ] **Step 5:** Коміт.

### Task 4: Нагадування в HTML

**Files:** `app/modules/telegram/bot.py` (`task_due_text`, `event_start_text`), `app/modules/reminders/service.py` (payload), `app/modules/notifications/channels.py`; Test: `tests/test_reminders.py`, `tests/test_notification_channels.py`

**Interfaces:**
- `task_due_text` → `⏰ <b>Write report</b>\n<i>Due at 18:00 · #12</i>`; `event_start_text` → `📅 <b>Standup</b>\n<i>Starts at 09:00, until 09:30</i>`.
- Payload усіх нагадувань і дайджестів отримує `"parse_mode": "HTML"`; `send_telegram` передає `parse_mode=payload.get("parse_mode")` (None для старих записів).

- [ ] **Step 1: Failing tests:** `test_task_due_reminder_is_html_and_escaped`, `test_channel_sends_html_when_the_payload_says_so`, `test_channel_sends_old_payload_as_plain_text`.
- [ ] **Step 2–5:** як вище.

### Task 5: Документація

- README (розділ «Telegram-бот»): кнопки з назвами, оновлення на місці, гортання, HTML; PLAN.md: відкрите питання 6 — вирішено (A, англійська).
- Перевірка в живому Telegram тестовим ботом (`taskflow_artem_dev_bot`): `/tasks`, `/today`, «Done», гортання, нагадування; скриншоти в PR.
