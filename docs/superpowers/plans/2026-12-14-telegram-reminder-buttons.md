# Telegram: кнопки «Done» і «відкласти» на нагадуваннях (#202) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** На нагадуванні про дедлайн задачі кнопки **✓ Done**, **⏰ 15 min**, **⏰ 1 h**, на нагадуванні про подію лише «відкласти»: **⏰ 5 min**, **⏰ 15 min**, **⏰ 1 h**. Натискання закриває задачу або один раз надсилає нагадування повторно, але ніколи після дедлайну чи початку події.

**Architecture:**
- **Кнопки при відправці.** Канал (`notifications/channels.py`) будує кнопки в момент відправки функцією з `telegram/bot.py`: кнопку «відкласти», чий час вийшов би за дедлайн, видно за справжнім «зараз», а не за часом створення нагадування.
- **Обробка натискань.** Натискання обробляє `on_button` у `telegram/bot.py`. «Done» викликає наявний `complete()`. «Відкласти» викликає нову функцію `reminders.service.snooze`: вона перевіряє, що задача чи подія та сама, і зберігає нове сповіщення того самого типу на `now + minutes`.
- **Повторне натискання.** `dedup_key` відкладеного нагадування містить `message_id` повідомлення, під яким натиснули. Тому повторне натискання під тим самим повідомленням нічого не дублює.
- **Повідомлення після натискання.** Його редагує наявний `_edit` з #200: кнопки зникають, текст каже, що сталося.

**Tech Stack:** aiogram 3.34 (Bot API 10.5), SQLAlchemy async, Celery-воркер, pytest з `tests/telegram_fake.py`.

**Spec:** issue #202 (`gh issue view 202`); оформлення — як у #200 (`docs/superpowers/plans/2026-12-13-telegram-message-format.md`).

## Global Constraints

- Мова повідомлень — англійська; HTML (`parse_mode="HTML"`), текст користувача через `_esc`.
- Кнопки задачі: `✓ Done`, `⏰ 15 min`, `⏰ 1 h`; події: `⏰ 5 min`, `⏰ 15 min`, `⏰ 1 h`. Інших тривалостей немає; 5 хв — лише для подій (рішення власника 14.12: типово нагадування про подію приходить за 15 хв, і без 5 хв відкласти було б нікуди).
- Кнопка «відкласти» показується, лише коли `now + minutes < target` (дедлайн чи початок); відкладене нагадування не надсилається після target (`payload["expires_at"] = target`, як у звичайного).
- Callback data ≤ 64 байти.
- Відкладене нагадування — новий рядок у `notifications` зі своїм `dedup_key`; ранковий план і вечірній підсумок кнопок не мають.
- SQL — лише в `app/modules/<x>/service.py`; хендлер у `bot.py` тонкий.

## Review Focus

1. Подвійне натискання «⏰ 15 min» (два кліки поспіль, або другий після того, як перший уже змінив повідомлення) — у базі одне відкладене нагадування (тест у Task 3).
2. Дедлайн перенесли на сайті між нагадуванням і натисканням «відкласти» — нічого не відкладається, пояснення замість помилки; нове нагадування прийде за новим дедлайном саме (тест у Task 3).
3. Задачу закрили чи видалили на сайті до натискання «Done» чи «відкласти» — спливне пояснення, кнопки зникають, без «Something went wrong» (тести в Task 2 і Task 3).
4. Чужий `task_id` у callback data (підроблена кнопка) — «not found», нічого не змінюється (тест у Task 3).
5. Відкладене нагадування саме приходить з кнопками, і його можна відкласти ще раз, але не за дедлайн (тест у Task 3).

---

### Task 1: Кнопки на нагадуваннях

**Files:**
- Modify: `app/modules/telegram/bot.py`, `app/modules/notifications/channels.py`
- Test: `tests/test_notification_channels.py`

**Interfaces:**
- Produces (`bot.py`): `SNOOZE_MINUTES = {"t": (15, 60), "e": (5, 15, 60)}`; `reminder_markup(type_: str, payload: dict[str, Any], now: datetime) -> InlineKeyboardMarkup | None`. Відповідь за `type_`:
  - `"task_due"`: `[✓ Done | ⏰ 15 min | ⏰ 1 h]` в один ряд;
  - `"event_start"`: лише кнопки «відкласти» (`⏰ 5 min`, `⏰ 15 min`, `⏰ 1 h`);
  - інший тип (дайджести) або payload без `task_id`/`event_id` чи `due_at`/`start_time`: `None`.
- Callback data:
  - `done:<task_id>:r` — новий view `r` (reminder) до `_DONE_DATA` з #200;
  - `snz:t:<task_id>:<target>:<minutes>` і `snz:e:<event_id>:<target>:<minutes>`, де `target` — epoch-секунди дедлайну чи початку (`int(target.timestamp())`), як у `reminders.target_key`.
- Кнопка «відкласти» на `m` хвилин є, лише якщо `now + m < target`. Якщо не лишилось жодної кнопки — `None`.
- `channels.send_telegram` передає `reply_markup=bot.reminder_markup(notification.type, notification.payload, datetime.now(UTC))`.

- [ ] **Step 1: Failing tests** у `tests/test_notification_channels.py`:
  - `test_task_reminder_has_done_and_snooze_buttons` — payload `{"text": …, "parse_mode": "HTML", "task_id": 12, "due_at": <now+2h>}`: кнопки `[("✓ Done", "done:12:r"), ("⏰ 15 min", f"snz:t:12:{epoch}:15"), ("⏰ 1 h", f"snz:t:12:{epoch}:60")]`;
  - `test_snooze_that_would_pass_the_deadline_is_not_offered` — `due_at = now+30 min` → лише `✓ Done` і `⏰ 15 min`; `due_at = now+10 min` → лише `✓ Done`;
  - `test_event_reminder_has_only_snooze` — `event_id`, `start_time = now+2h` → `⏰ 5 min`, `⏰ 15 min`, `⏰ 1 h` з `snz:e:…`;
  - `test_event_reminder_with_the_default_lead_offers_five_minutes` — `start_time = now+15 min` → лише `⏰ 5 min`;
  - `test_digest_has_no_buttons` — тип `morning_plan` → `reply_markup is None`.
- [ ] **Step 2:** Запустити — падають (`reply_markup` немає).
- [ ] **Step 3:** Реалізувати `reminder_markup` і передачу в каналі.
- [ ] **Step 4:** Зелені разом з рештою `tests/test_notification_channels.py`.
- [ ] **Step 5:** Коміт.

### Task 2: «✓ Done» з нагадування

**Files:** `app/modules/telegram/bot.py`; Test: `tests/test_telegram_commands.py`

**Interfaces:**
- Consumes: `done:<id>:r` з Task 1; `complete()` і `_edit(bot, message, reply)` з #200.
- `on_button` для view `r` закриває задачу і відповідає так:
  - **спливне вікно:** `short` з `complete()`;
  - **редагування повідомлення:** текст `complete()` (`✅ Done: <b>Title</b>`, `Already done: <b>Title</b>` або `Task #12 not found.`), без кнопок;
  - **нового повідомлення немає.**
- `_edit`: два однакові `except` з #200 об'єднати в один `except TelegramAPIError` з раннім `return` для «message is not modified». Це обіцянка з треду PR #270.

- [ ] **Step 1: Failing tests:**
  - `test_done_from_a_reminder_closes_the_task_and_edits_the_reminder` — після `_press(f"done:{id}:r")`:
    - статус `done`;
    - `_answers == ["✅ Done: Report"]`;
    - одне `EditMessageText` з текстом `"✅ Done: <b>Report</b>"` і `reply_markup is None`;
    - `sent() == []`.
  - `test_done_from_a_reminder_on_a_task_closed_on_the_site` — задачу закрито до натискання:
    - `_answers == ["Already done: Report"]`;
    - редагування на `"Already done: <b>Report</b>"`;
    - без `SOMETHING_WRONG`.
  - `test_done_from_a_reminder_on_a_deleted_task` — `_answers == ["Not found"]`, редагування на `f"Task #{id} not found."`.
- [ ] **Step 2:** Падають (view `r` не розпізнається: `answered == [None]`, редагування немає).
- [ ] **Step 3:** Реалізувати; рефакторинг `_edit`.
- [ ] **Step 4:** Зелені разом з усім `tests/test_telegram_commands.py`.
- [ ] **Step 5:** Коміт.

### Task 3: «⏰ відкласти»

**Files:**
- Modify: `app/modules/reminders/service.py`, `app/modules/telegram/bot.py`
- Test: `tests/test_telegram_commands.py`

**Interfaces:**
- Produces (`reminders/service.py`):
  ```python
  class SnoozeOutcome(enum.StrEnum):
      SNOOZED = "snoozed"; GONE = "gone"; CLOSED = "closed"; MOVED = "moved"; TOO_LATE = "too_late"

  @dataclass(frozen=True)
  class Snooze:
      outcome: SnoozeOutcome
      title: str | None = None       # для тексту відповіді
      at: datetime | None = None     # коли прийде відкладене (SNOOZED), у поясі користувача
      target: datetime | None = None # дедлайн чи початок, у поясі користувача

  async def snooze(session, user_id: int, kind: str, item_id: int, target: datetime,
                   minutes: int, message_id: int) -> Snooze
  ```
  - `kind`: `"t"` (задача) або `"e"` (подія).
  - Не комітить.
  - Порядок перевірок:
    1. Задачі чи події немає, або вона іншого користувача → `GONE`.
    2. Задача не у `OPEN_STATUSES` → `CLOSED`.
    3. `due_at` чи `start_time` не дорівнює `target` (з точністю до секунди) → `MOVED`.
    4. `now + minutes >= target` → `TOO_LATE`.
    5. Інакше `create_notification`:
       - тип `TASK_DUE` / `EVENT_START`;
       - `dedup_key = f"{target_key(type_, item_id, target)}:snooze:{message_id}"`;
       - `scheduled_at = now + minutes`;
       - payload з `_task_payload` / `_event_payload`, тобто з тим самим текстом і `expires_at = target`.

     Повертає `SNOOZED` з `at` = `scheduled_at` уже збереженого рядка: повторне натискання повертає перший час.
  - `now` — `func.now()` бази, як у решті модуля (через `select(func.now())`).
- `bot.py`:
  - `_SNOOZE_DATA = re.compile(r"snz:([te]):([1-9][0-9]{0,9}):([0-9]{1,11}):(5|15|60)")`; хвилини, яких немає в `SNOOZE_MINUTES[kind]` (`snz:t:…:5`), — як невідома кнопка: `callback.answer()` без дії.
  - `reminders` імпортується всередині `create_dispatcher`, бо `reminders.service` імпортує `bot`, і на рівні модуля вийшов би цикл.
  - Тексти редагування повідомлення (HTML):

    | Результат | Текст |
    |---|---|
    | `SNOOZED` | `⏰ Snoozed until 18:15: <b>Title</b>` |
    | `GONE` | `This task no longer exists.` / `This event no longer exists.` |
    | `CLOSED` | `Already done: <b>Title</b>` |
    | `MOVED` | `The deadline of <b>Title</b> has moved: a reminder for the new one will come.` / `<b>Title</b> has moved: a reminder for the new time will come.` |
    | `TOO_LATE` | без редагування, лише спливне вікно |

  - Спливне вікно (простий текст):
    - `SNOOZED`: `⏰ Snoozed until 18:15`;
    - `TOO_LATE`: `Too late to snooze: it's at 18:00`;
    - інші результати: перший рядок тексту без тегів.
  - Час показувати через `_when(moment, now)` у поясі користувача.

- [ ] **Step 1: Failing tests** (задача з `due_at = now + 2 h`, `message_id = 5` з `callback_update`):
  - `test_snooze_stores_one_reminder_due_later` — `snz:t:<id>:<epoch>:15`:
    - у `notifications` один новий рядок `task_due`, `scheduled_at ≈ now + 15 min`;
    - `payload["expires_at"] == due_at`, `dedup_key` закінчується на `:snooze:5`;
    - відповідь `⏰ Snoozed until …`, редагування без кнопок, `sent() == []`.
  - `test_snooze_twice_stores_it_once` — два натискання (15, потім 60) під тим самим повідомленням дають один рядок, а друга відповідь називає перший час.
  - `test_snooze_after_the_deadline_moved_does_nothing` — `due_at` змінено після рендеру кнопки: рядків немає, редагування `The deadline of …`.
  - `test_snooze_on_a_closed_or_deleted_task` — `Already done: …` / `This task no longer exists.`, рядків немає.
  - `test_snooze_of_another_users_task_is_not_found` — чужий `task_id` дає `This task no longer exists.`; рядків немає, статус задачі не змінено.
  - `test_snooze_too_late_says_so` — `due_at = now + 10 min`, кнопка `15`:
    - спливне вікно `Too late to snooze: it's at …`;
    - редагування немає, рядків немає.
  - `test_snooze_event` — подія через `snz:e:…:60`: рядок `event_start`, `expires_at == start_time`.
  - `test_snooze_event_by_five_minutes` — подія з `start_time = now + 15 min`, `snz:e:…:5`: рядок з `scheduled_at ≈ now + 5 min`.
  - `test_snoozed_reminder_is_sent_with_buttons` (`tests/test_reminders.py` або `test_notification_channels.py`) — відкладений рядок, доставлений через `telegram_channel`, має кнопки з Task 1; якщо до дедлайну менше 15 хв, лише `✓ Done`.
  - Розширити `test_done_button_with_bad_data_is_ignored`:
    - `snz:t:1:1:5`, `snz:x:1:1:15`, `snz:t:0:1:15`;
    - `snz:t:1:123456789012:15` (12 цифр).
- [ ] **Step 2:** Падають.
- [ ] **Step 3:** Реалізувати `snooze` і гілку в `on_button`.
- [ ] **Step 4:** Зелені: `tests/test_telegram_commands.py tests/test_reminders.py tests/test_notification_channels.py`.
- [ ] **Step 5:** Коміт.

### Task 4: Документація і жива перевірка

- [ ] README, розділ «Нагадування»:
  - кнопки на нагадуваннях;
  - правило «не за дедлайн»;
  - один раз на повідомлення;
  - що бачить користувач, якщо задачу закрили, видалили чи перенесли.
- [ ] Перевірка тестовим ботом на dev-базі:
  - надіслати нагадування з кнопками через `telegram_channel` і переконатися, що Telegram його прийняв;
  - натискання перевіряє власник.
- [ ] Повний `pytest`, `ruff check`, `ruff format --check`, `mypy app`; коміт.
