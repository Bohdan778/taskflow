# Telegram: звички в боті (#201) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Звички в Telegram-боті:
- `/habits` показує звички на сьогодні зі стріками й відміткою в один дотик, і має перемикач на тиждень;
- звички є в ранковому плані та у вечірньому підсумку (з кнопками відмітки);
- окреме нагадування про невідмічені звички в обраний час, з перемикачем і часом у Settings → Reminders.

**Architecture:**
- **Логіка відмітки в сервісі звичок.** Дотик до звички — нова `habits.service.tap_habit`, що викликає наявні `log_habit` / `unlog_habit`. Тому відмітки з бота й із сайту — ті самі рядки `habit_logs` (#263).
- **Дані для екранів.** Список і тиждень будуються в `telegram/bot.py` з наявної `habits.service.habits_for_day` (там уже є стрік, стан дня і всі відмітки).
- **Кнопки дайджестів і нагадування.** Вечірній підсумок і нагадування про звички отримують кнопки при відправці: розширюємо наявну `bot.reminder_markup`, яку викликає канал. Звички для кнопок лежать у `payload["habits"]`.
- **Що редагує натискання.**
  - Під `/habits` натискання перерисовує все повідомлення.
  - Під дайджестом чи нагадуванням змінюється лише натиснута кнопка (`edit_message_reply_markup`), текст лишається.
- **Нове нагадування.** Нагадування про звички — новий тип `habit_reminder` у `reminders.service.schedule_digests`, раз на локальний день користувача. Нові поля налаштувань додаються Alembic-міграцією.

**Tech Stack:** aiogram 3.34, SQLAlchemy async + Alembic, Celery, pytest з `tests/telegram_fake.py`, React + shadcn (base-nova), vitest.

**Spec:** issue #201 (`gh issue view 201`). Оформлення — як у #200 (`docs/superpowers/plans/2026-12-13-telegram-message-format.md`), кнопки під нагадуваннями — як у #202 (`docs/superpowers/plans/2026-12-14-telegram-reminder-buttons.md`).

## Global Constraints

- Тексти бота англійською, HTML (`parse_mode=HTML`), назви звичок через `_esc`, у кнопках через `_short`-подібне обрізання до `MAX_BUTTON_TITLE` (24).
- Дні — у часовому поясі користувача (`user_service.today`); день, який відмічає кнопка, записаний у callback data. Натискання після півночі під учорашнім повідомленням відмічає вчорашній день — те, що на екрані.
- Callback data ≤ 64 байти:
  - `hab:<habit_id>:<YYYYMMDD>:<l|k>` — `l` перерисовує список `/habits`, `k` змінює лише кнопку;
  - `habv:<l|w>` — перемикає список і тиждень.
- Дотик:
  - звичайна звичка (target 1) — відмітити або зняти відмітку;
  - кількісна (target N) — `+1`, поки менше N; на N дотик знімає одну відмітку (як «One less» на сайті). Тонке керування лишається на сайті.
- Показуються лише звички зі списку (не архів), у порядку користувача; тих, що сьогодні не за розкладом (`day.scheduled == False`), кнопок немає, вони одним рядком «Not today: …».
- Нові налаштування:
  - `remind_habits: bool`, типово `true`;
  - `habit_reminder_time: time`, типово `20:00`, локальний час.
  - Нагадування надходить щодня (не лише в робочі дні), у межах `DIGEST_GRACE`, і лише якщо є звички на сьогодні без відмітки.
- SQL лише в `app/modules/<x>/service.py`; хендлери в `bot.py` тонкі; налаштування — через `app/core/config.py`.
- Поза планом (у issue «пізніше, необовʼязково»): повідомлення про рубежі стріку і заморозка стріку — окреме issue після цього PR.
- Зміни схеми лише через Alembic; нові колонки з `server_default`, тож існуючі рядки заповнюються одразу (як `c3e7a9b1d5f4_user_settings_reminders.py`).

## Review Focus

1. **Подвійний дотик** до звичайної звички, швидко двічі: перший відмічає, другий знімає. Жоден дотик не дає «Something went wrong»: `AlreadyLogged` і `MarkNotFound` від паралельного запиту — це спливне «Already marked» / «Not marked», і повідомлення перерисовується зі стану бази (тест у Task 2).
2. **Звичку видалили чи архівували на сайті** до дотику: спливне «This habit no longer exists» чи «This habit is archived», список перерисовується без неї (тест у Task 2). Підроблений `habit_id` > 2³¹−1 — те саме, без помилки БД (тест у Task 2).
3. **Багато звичок або довгі назви.**
   - Повідомлення `/habits` вкладається в `MAX_REPLY` (тест на 60 звичок з назвами по 100 символів у Task 2).
   - Ранковий план з довгим списком задач і звичками теж вкладається (тест у Task 4).
   - Кнопок звичок не більше `MAX_HABIT_BUTTONS = 40`.
4. **Вечірній підсумок, надісланий після півночі** (кінець дня 00:00), відмічає підсумований день, а не новий. Те саме для нагадування, надісланого в межах grace після півночі (тести в Task 4 і Task 5).
5. **Нагадування про звички без звичок на сьогодні** (усі відмічені, звичок немає, сьогодні не за розкладом) не надсилається і не зберігається. Користувач без прив'язаного Telegram його не отримує (тест у Task 5).

---

### Task 1: `tap_habit` — відмітка в один дотик у сервісі звичок

**Files:**
- Modify: `app/modules/habits/service.py`
- Test: `tests/test_habit_tap.py` (новий; фікстури як у `tests/test_habit_targets.py`, хелпери з `tests/habit_helpers.py`)

**Interfaces:**
- Produces:
  ```python
  class TapOutcome(enum.StrEnum):
      MARKED = "marked"       # one mark added
      UNMARKED = "unmarked"   # one mark taken back
      ALREADY = "already"     # a concurrent tap reached the target first
      NOTHING = "nothing"     # a concurrent tap took the last mark first

  @dataclass(frozen=True)
  class Tap:
      outcome: TapOutcome
      name: str
      count: int   # marks of the day after the tap
      target: int

  async def tap_habit(session, user_id: int, habit_id: int, day: date) -> Tap
  ```
  Raises `HabitNotFound` (also for an archived habit: a new `HabitArchived(LookupError)` raised before any write), `FutureDate`, `TooEarly`.

- [ ] **Step 1: Write the failing tests**
  - `test_tap_marks_a_plain_habit_then_unmarks_it`: перший `tap_habit` → `MARKED`, `count == 1`; другий → `UNMARKED`, `count == 0`, рядка `habit_logs` немає.
  - `test_tap_adds_one_up_to_the_target_then_takes_one_back`: target 3 — три дотики дають `count` 1, 2, 3 (`MARKED`), четвертий — `UNMARKED`, `count == 2`.
  - `test_tap_is_the_same_mark_as_the_web`: дотик → `GET /api/v1/habits` (клієнт з `conftest`) показує `day.count == 1`, `day.done is True`; `POST /api/v1/habits/{id}/logs` з сайту → наступний `tap_habit` дає `UNMARKED`.
  - `test_tap_on_an_archived_habit_raises_archived` і `test_tap_on_another_users_habit_raises_not_found`.
  - `test_tap_on_a_past_day_marks_that_day`: `day = today - 1` → лог саме на вчора.

- [ ] **Step 2: Run — expect FAIL**
  Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_habit_tap.py -q`
  Expected: FAIL, `ImportError: cannot import name 'tap_habit'`.

- [ ] **Step 3: Implement `tap_habit` in `app/modules/habits/service.py`**
  - Read the day's count under `_locked_habit` (so a tap and a web mark serialize).
  - `count < target` → `log_habit`, and `AlreadyLogged` → `ALREADY`.
  - Otherwise → `unlog_habit`, and `MarkNotFound` → `NOTHING`.
  - Return the count read after the write.

- [ ] **Step 4: Run — expect PASS**, then `pytest tests/test_habits.py tests/test_habit_targets.py -q` (unchanged behavior).

- [ ] **Step 5: Commit** `Habits: one-tap mark for the bot (#201)`

---

### Task 2: `/habits` — список на сьогодні з відміткою в один дотик

**Files:**
- Modify: `app/modules/telegram/bot.py` (тексти, `habits_reply`, `habit_buttons`, обробка `hab:…:l` у `on_button`, `COMMANDS`, `HELP`)
- Test: `tests/test_telegram_habits.py` (новий; `FakeTelegram`, `message_update`, `callback_update` з `tests/telegram_fake.py`)

**Interfaces:**
- Consumes: `tap_habit`, `Tap`, `TapOutcome`, `HabitArchived` (Task 1); `habits_service.habits_for_day(session, user_id, day)`.
- Produces:
  ```python
  MAX_HABIT_BUTTONS = 40
  _HABIT_DATA = re.compile(r"hab:([1-9][0-9]{0,9}):([0-9]{8}):([lk])")
  _HABIT_VIEW = re.compile(r"habv:([lw])")

  def habit_label(name: str, count: int, target: int) -> str
      # "✅ Read" / "⬜ Read" / "⬜ Water 3/8" / "✅ Water 8/8"
  def habit_button(habit_id: int, name: str, count: int, target: int, day: date, view: str) -> InlineKeyboardButton
  def streak_text(current: int, unit: StreakUnit) -> str | None   # "🔥 5 days", "🔥 1 week", None for 0
  async def habits_reply(session, user_id: int, day: date | None = None) -> Reply
  async def tap_reply(session, user_id: int, habit_id: int, day: date) -> tuple[str, Tap | None]
      # popup text and the tap (None when refused)
  ```

Вигляд (`<YYYYMMDD>` — день повідомлення):
```
<b>🔁 Habits, Mon 14 Dec</b>

✅ Read · 🔥 5 days
⬜ Water 3/8 · 🔥 2 days
⬜ Gym · 2/3 this week · 🔥 1 week

<i>Not today: Swim</i>
```
- Кнопки: по 2 в ряд (`BUTTONS_PER_ROW`), останній ряд — `📅 Week` (`habv:w`).
- Без звичок: `No habits yet. Add them on the Habits page in TaskFlow.`, без кнопок.
- Рядок `· N/M this week` лише для `weekly_count`.

- [ ] **Step 1: Write the failing tests**
  - `test_habits_lists_todays_habits_with_streaks_and_buttons`: дві звички, одна відмічена з 5-денним стріком. Текст містить `✅ Read · 🔥 5 days` і `⬜ Water`; кнопки `✅ Read` з `hab:<id>:<YYYYMMDD>:l` і `📅 Week`.
  - `test_tapping_a_habit_marks_it_and_redraws_the_list`: `callback_update("hab:<id>:<day>:l")` → лог у базі. Повідомлення відредаговане (`edit_message_text`), у ньому `✅ Read`; спливне `✓ Read`.
  - `test_tapping_again_unmarks`: другий дотик → лога немає, `⬜ Read`, спливне `Unmarked: Read`.
  - `test_quantity_habit_counts_up_to_the_target`: target 2: `⬜ Water 0/2` → `⬜ Water 1/2` → `✅ Water 2/2`.
  - `test_habits_not_due_today_are_listed_without_buttons`: звичка «будні», неділя → `Not today: Swim`, кнопки немає.
  - `test_tap_on_a_deleted_habit_explains_and_redraws` / `..._archived_...`: спливне `This habit no longer exists.` / `This habit is archived.`; список без неї; жодного `SOMETHING_WRONG`.
  - `test_tap_with_a_forged_huge_id_explains`: `hab:99999999999:<day>:l` → як видалена, без виключення.
  - `test_tap_on_yesterdays_list_marks_yesterday`: день у data = вчора → лог на вчора.
  - `test_habits_reply_fits_with_many_long_habits`: 60 звичок × 100 символів → `_visible_len(text) <= MAX_REPLY`. Кнопок ≤ `MAX_HABIT_BUTTONS` + 1, і `+N more on the Habits page` у тексті.
  - `test_habits_not_linked`: непривʼязаний акаунт → `NOT_LINKED`.
  - `test_habits_in_commands_and_help`: `/habits` є в `COMMANDS` і `HELP`.

- [ ] **Step 2: Run — expect FAIL**
  Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_telegram_habits.py -q`
  Expected: FAIL (немає `habits_reply`, `/habits` дає `UNKNOWN`).

- [ ] **Step 3: Implement** у `bot.py`:
  - `habits_reply`: текст через `_fit`, як у `today_reply`.
  - `tap_reply`:
    - id > `_MAX_TASK_ID` → «no longer exists» без запиту;
    - день з `YYYYMMDD` (невалідний → `callback.answer()` без дій);
    - `HabitNotFound` / `HabitArchived` / `FutureDate` → свої тексти.
  - Хендлер `Command("habits")` через `answer(...)`.
  - У `on_button`:
    - `hab:…:l` → `tap_reply`, commit, `callback.answer(short)` під `suppress(TelegramAPIError)`, `_edit(bot, message, await habits_reply(session, user_id, day))`;
    - `habv:l` → `_edit(..., habits_reply(...))` (вигляд `w` — Task 3).
  - Рядок у `COMMANDS`: `BotCommand(command="habits", description="Today's habits: mark them in one tap")`; рядок у `HELP`.

- [ ] **Step 4: Run — expect PASS**; also `pytest tests/test_telegram_commands.py tests/test_telegram.py -q`.

- [ ] **Step 5: Commit** `Telegram: /habits with one-tap marks and streaks (#201)`

---

### Task 3: Тиждень звичок

**Files:**
- Modify: `app/modules/telegram/bot.py` (`habits_week_reply`, `habv:w`)
- Test: `tests/test_telegram_habits.py`

**Interfaces:**
- Consumes: `habits_for_day` (його `logs` і `frequency_type` / `frequency_value`), `HabitSchedule` з `app/modules/habits/schedule.py`, `_HABIT_VIEW` (Task 2).
- Produces: `async def habits_week_reply(session, user_id: int) -> Reply`

Вигляд — 7 днів, що закінчуються сьогодні:
- `✅` — день виконано (`count >= target`);
- `⬜` — за розкладом, але не виконано;
- `▫️` — не за розкладом.

Рядок дат — у `<code>`, кнопка `← Today` (`habv:l`):
```
<b>📅 Habits, last 7 days</b>
<code>Tu We Th Fr Sa Su Mo</code>
✅✅⬜✅✅▫️✅  Read · 🔥 3 days
```

- [ ] **Step 1: Write the failing tests**
  - `test_week_view_marks_the_last_seven_days`: відмітки на сьогодні і позавчора → `⬜✅⬜⬜⬜⬜✅`-послідовність у потрібному порядку (останній символ — сьогодні).
  - `test_week_view_shows_days_off_for_weekday_habits`: звичка Пн–Пт → вихідні як `▫️`.
  - `test_week_button_switches_and_back`: `habv:w` → редагування з `📅 Habits, last 7 days`; `habv:l` → назад до списку.
  - `test_week_view_quantity_day_counts_only_at_target`: target 3, на день 2 відмітки → `⬜`.

- [ ] **Step 2: Run — expect FAIL** (`habv:w` нічого не робить).
- [ ] **Step 3: Implement** `habits_week_reply` і гілку `habv:w` в `on_button`; ліміт тексту через `_fit`.
- [ ] **Step 4: Run — expect PASS.**
- [ ] **Step 5: Commit** `Telegram: last 7 days of habits (#201)`

---

### Task 4: Звички в ранковому плані й вечірньому підсумку

**Files:**
- Modify:
  - `app/modules/telegram/bot.py`: `morning_plan_text`, `evening_summary_text`, `today_reply(..., room=MAX_REPLY)`, `reminder_markup`, гілка `hab:…:k`;
  - `app/modules/reminders/service.py`: payload вечірнього підсумку `habits`.
- Test: `tests/test_reminders.py`, `tests/test_telegram_habits.py`, `tests/test_notification_channels.py`

**Interfaces:**
- Consumes: `habits_for_day`, `habit_label`, `habit_button` (Task 2), `tap_habit` (Task 1).
- Produces:
  ```python
  def unmarked_habits(habits: list[HabitWithLogs]) -> list[dict[str, Any]]
      # due on the day and not done, in order, at most MAX_HABIT_BUTTONS:
      # [{"id": 3, "name": "Read", "count": 0, "target": 1}, ...]
  async def habits_section(session, user_id: int, day: date) -> tuple[str, list[dict[str, Any]]]
      # ("<b>🔁 Habits</b>\n⬜ Read\n⬜ Water 0/8", unmarked) — ("", []) without any
  def reminder_markup(type_, payload, now)  # + EVENING_SUMMARY / HABIT_REMINDER:
      # one button per payload["habits"], data hab:<id>:<payload day>:k
  ```
  - `_digest(...)` приймає `text` як `Callable[[], Awaitable[tuple[str, list]]]`: текст і звички. Payload: `{"text", "parse_mode", "day", "habits"}`.
  - `morning_plan_text` / `evening_summary_text` повертають `(text, habits)`; у ранкового плану `habits` завжди `[]`, кнопок немає.

- [ ] **Step 1: Write the failing tests**
  - `test_morning_plan_lists_todays_habits` (reminders): текст ранкового плану містить `🔁 Habits` і `⬜ Read`; звички не за розкладом немає. Без звичок секції немає.
  - `test_morning_plan_fits_with_long_tasks_and_habits`: 20 задач по 100 символів і 40 звичок → `_visible_len <= MAX_REPLY`.
  - `test_evening_summary_lists_unmarked_habits_with_buttons`:
    - секція `🔁 Habits not marked (1)`, відмічена звичка не згадується;
    - `payload["habits"] == [{"id": …, "name": "Water", "count": 0, "target": 1}]`;
    - `reminder_markup(EVENING_SUMMARY, payload, now)` дає кнопку `⬜ Water` з `hab:<id>:<day>:k`.
  - `test_channel_sends_the_summary_with_habit_buttons` (notification_channels): `send_message` отримав `reply_markup` з кнопкою звички.
  - `test_tap_under_a_summary_changes_only_that_button` (telegram_habits):
    - повідомлення з кнопками `⬜ Read`, `⬜ Water`; дотик `hab:<read>:<day>:k`;
    - `edit_message_reply_markup` з `✅ Read`, `⬜ Water`; текст не редагувався.
  - `test_summary_sent_after_midnight_marks_the_summed_day`: `work_day_end = 00:00`, payload `day` = вчора → дотик пише лог на вчора.

- [ ] **Step 2: Run — expect FAIL.**
- [ ] **Step 3: Implement**
  - Секції в обох дайджестах.
  - `today_reply` отримує `room`: ранковий план передає `MAX_REPLY - _visible_len(habits) - 30`.
  - `reminder_markup` будує кнопки з payload.
  - Гілка `k` в `on_button`:
    - бере `callback.message.reply_markup`;
    - замінює лише кнопку з тим самим `callback_data` на `habit_button(...)` з новим `count`;
    - надсилає `bot.edit_message_reply_markup`. «message is not modified» ігнорується, як у `_edit`.
- [ ] **Step 4: Run — expect PASS**; `pytest tests/test_reminders.py tests/test_notification_channels.py tests/test_telegram_commands.py -q`.
- [ ] **Step 5: Commit** `Telegram: habits in the morning plan and the evening summary (#201)`

---

### Task 5: Нагадування про невідмічені звички + налаштування

**Files:**
- Create: `migrations/versions/<rev>_user_settings_habit_reminder.py` (down_revision = поточна голова: `alembic heads`)
- Modify:
  - `app/modules/users/models.py`, `app/modules/users/schemas.py` (Read, Update, `not_null`);
  - `app/modules/reminders/service.py`: `HABIT_REMINDER`, `schedule_digests`, вибірка користувачів;
  - `app/modules/telegram/bot.py`: `habit_reminder_text`.
- Test: `tests/test_user_settings.py`, `tests/test_reminders.py`, `tests/test_migrations.py` (наявні перевірки upgrade/downgrade мають пройти)

**Interfaces:**
- Consumes: `habits_section` / `unmarked_habits` (Task 4), `_digest` з `(text, habits)`.
- Produces:
  - `HABIT_REMINDER = "habit_reminder"`; ключ `habit_reminder:<YYYY-MM-DD>`.
  - `UserSettings.remind_habits: bool` (server_default `true`), `UserSettings.habit_reminder_time: time` (server_default `'20:00'`).
  - API: `remind_habits`, `habit_reminder_time` (`LocalTime`) у `UserSettingsRead` / `UserSettingsUpdate`.
  - `async def habit_reminder_text(session, user_id, day) -> tuple[str, list[dict]]` повертає `("", [])`, коли невідмічених немає.
  - Текст: `<b>🔁 Habits left for today</b>` + рядки `⬜ …`.

- [ ] **Step 1: Write the failing tests**
  - `test_settings_have_habit_reminder_defaults`: `GET /users/me/settings` → `remind_habits is True`, `habit_reminder_time == "20:00:00"`; PATCH `{"habit_reminder_time": "07:30"}` зберігається; `null` → 422.
  - `test_habit_reminder_at_the_chosen_time`:
    - час 20:00, Europe/Kyiv;
    - `schedule_digests` о 19:59 локального часу → нічого; о 20:00 → один `habit_reminder` з `payload["habits"]`;
    - повторний запуск о 20:01 → дубля немає.
  - `test_habit_reminder_every_day_not_only_work_days`: неділя (не робочий день) → надходить.
  - `test_no_habit_reminder_when_all_marked_or_none_due`: усі відмічені → нічого не збережено; звичка лише по будніх у неділю → нічого.
  - `test_no_habit_reminder_when_switched_off_or_not_linked`.
  - `test_habit_reminder_late_within_grace_after_midnight_is_for_its_day`: час 23:30, запуск о 00:10 → `day` = вчора; о 00:31 → нічого.
  - `test_habit_reminder_markup`: `reminder_markup(HABIT_REMINDER, payload, now)` → кнопки `hab:<id>:<day>:k`.

- [ ] **Step 2: Run — expect FAIL.**
- [ ] **Step 3: Implement**
  - Міграція: дві колонки з `server_default`, downgrade їх прибирає.
  - Поля в моделі й схемах; опис у `Field(description=...)`.
  - У `schedule_digests`:
    - вибірка `or_(morning_plan, evening_summary, remind_habits)`;
    - для `today` і `today - 1` — вікно `[_at(day, habit_reminder_time), +DIGEST_GRACE)` без перевірки `work_days`;
    - `_digest(... HABIT_REMINDER ...)` пропускає збереження, коли `habits == []`.
- [ ] **Step 4: Run — expect PASS**; `alembic upgrade head && alembic downgrade -1 && alembic upgrade head` на локальній БД; `pytest tests/test_migrations.py tests/test_user_settings.py tests/test_reminders.py -q`.
- [ ] **Step 5: Commit** `Reminders: a habit reminder at a chosen time (#201)`

---

### Task 6: Settings → Reminders — перемикач і час нагадування про звички

**Files:**
- Modify:
  - `frontend/src/features/settings/reminders-card.tsx`;
  - `frontend/src/lib/api/schema.d.ts` (через `npm run gen:api` після експорту `openapi.json`, як у #194);
  - `frontend/src/features/calendar/api.ts`, якщо `UserSettings` там перелічує поля.
- Test: `frontend/src/features/settings/reminders-card.test.tsx`

**Interfaces:**
- Consumes: API-поля `remind_habits`, `habit_reminder_time` (Task 5).
- Produces:
  - `Toggle` + `"remind_habits"`;
  - нове поле `habit_reminder_time`: `<Input type="time" step={60}>`, у формі `"HH:MM"`, сервер віддає `"HH:MM:SS"`;
  - 422 від сервера для нього — поруч з полем, як для хвилин.

Підпис і опис:
- **Habit reminder** — «A list of the habits not yet marked today, at this time, every day.»
- Поле часу вимкнене, коли перемикач вимкнений, як хвилини.

- [ ] **Step 1: Write the failing tests** (vitest):
  - `shows the habit reminder switch and time`: значення з API (`20:00`) у полі, перемикач увімкнений.
  - `saves a new habit reminder time`: змінити на `07:30`, Save → PATCH з `{"habit_reminder_time": "07:30"}` (лише змінені поля, як зараз).
  - `shows the server's error next to the time field`: 422 `loc: ["body","habit_reminder_time"]` → повідомлення біля поля.
  - `disables the habit reminder when Telegram is not linked` (усе поле вимкнене, як інші).
- [ ] **Step 2: Run — expect FAIL**: `cd frontend && npx vitest run src/features/settings/reminders-card.test.tsx`
- [ ] **Step 3: Implement** (скіли `shadcn`, `ui-ux-pro-max`: `Field` + `FieldLabel`, `data-invalid`/`aria-invalid`, без ручних `dark:`).
- [ ] **Step 4: Run — expect PASS**; `npm run lint && npx tsc -b && npx vitest run`.
- [ ] **Step 5: Перевірка в браузері** (`playwright-cli` з тимчасової теки): Settings → Reminders у світлій і темній темі, збереження часу, консоль без помилок; скриншоти для PR.
- [ ] **Step 6: Commit** `Settings: habit reminder switch and time (#201)`

---

### Task 7: Документація і перевірка наживо

**Files:**
- Modify: `README.md` (розділи Telegram і Reminders: `/habits`, тиждень, звички в дайджестах, нагадування про звички та його налаштування)

- [ ] **Step 1:** Оновити README.
- [ ] **Step 2:** Повна перевірка:
  - `ruff check . && ruff format --check . && mypy app`;
  - `/c/taskflow/venv/Scripts/python.exe -m pytest -q` (відомий локальний flaky `test_candidates_read_only_the_next_day_through_an_index` — див. #275);
  - фронтенд: `npm run lint && npx tsc -b && npx vitest run`.
- [ ] **Step 3:** Наживо (коли розробник зможе — бот на телефоні):
  - `/habits`, дотик, повторний дотик, тиждень;
  - нагадування про звички на час через 2 хв;
  - відмітка з'являється на сайті (Habits → Today), і навпаки.
- [ ] **Step 4: Commit** `Docs: habits in the Telegram bot (#201)`
