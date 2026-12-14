# Telegram: швидке додавання задачі з повідомлення (#203) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Звичайне або переслане повідомлення в приватному чаті з ботом → чернетка задачі з кнопками **Create** і **Cancel**. Задача створюється лише після **Create**, один раз.

**Architecture:**
- **Розбір тексту.** Чистий модуль `app/modules/telegram/quick_add.py` перетворює текст на чернетку (`QuickDraft`). Перший рядок розбирає наявний `parse_add` (той самий синтаксис, що в `/add`), решта рядків іде в опис.
- **Де живе чернетка.** У таблиці `telegram_task_drafts`, бо callback data — до 64 байт, і текст туди не вміщається. Кнопки несуть лише id чернетки. **Create** блокує рядок (`FOR UPDATE`), створює задачу і видаляє чернетку. Тому повторне чи одночасне натискання знаходить чернетку вже видаленою, і дубля не буде. Чернетки старші за 7 днів видаляються, коли користувач зберігає нову, тож окремий worker не потрібен.
- **Бот.** `on_other` (зараз відповідає «I don't know that command») для тексту чи підпису до медіа відповідає чернеткою, як reply на вихідне повідомлення. Невідома команда (`/nope`) і повідомлення без тексту (стікер) отримують `UNKNOWN`, як і раніше. Новий префікс callback `qd:`.

**Tech Stack:** aiogram 3.34, SQLAlchemy async + Alembic, pytest з `tests/telegram_fake.py`.

**Spec:** issue #203 (`gh issue view 203`); аналіз — #199. Оформлення — як у #200 (`docs/superpowers/plans/2026-12-13-telegram-message-format.md`).

## Global Constraints

- Тексти бота англійською, HTML (`parse_mode=HTML`), користувацький текст через `_esc`.
- Без підтвердження нічого не створюється. Повідомлення в групах ігноруються, як і команди (`private`-фільтр).
- Розбір дат і пріоритету — лише в межах `parse_add` (`today|tomorrow|сьогодні|завтра|DD.MM|YYYY-MM-DD`, `HH:MM`, `!1-!5` у кінці рядка). Розбір довільної фрази й голосу — фаза 5 (#33–#36), не тут.
- Назва ≤ `TITLE_MAX` (200), опис ≤ `DESCRIPTION_MAX` (5000, #253). Текст повідомлення Telegram ≤ 4096, підпис ≤ 1024, тож опис межі не перевищить.
- Callback data: `qd:<draft_id>:c` (Create) і `qd:<draft_id>:x` (Cancel).
- **Реакція.** Специфікація просить ✅, але ✅ немає серед реакцій, які `setMessageReaction` приймає від бота (стандартний список Telegram; на ✅ API відповідає `REACTION_INVALID`). Тому ставимо 👍, константа `CREATED_REACTION = "👍"`. Помилку реакції (повідомлення видалене, реакції вимкнено) ігноруємо: задача вже створена.

## Review Focus

1. **Перший рядок довший за 200 символів.** Назва обрізається до 200 з `…`, а повний текст іде в опис. Помилки «title is too long», як у `/add`, немає (тест у Task 1).
2. **Рядок лише з датою чи часом** (`tomorrow 18:00`). `parse_add` дав би порожню назву і `USAGE`. Тут назвою стає весь рядок без розбору, а дати немає (тест у Task 1).
3. **Невірна дата в пересланому тексті** (`31.02`, `25:00`). Переслане повідомлення користувач виправити не може: назва йде без розбору, а помилки немає. У власному тексті користувач отримує помилку `parse_add`, як у `/add` (тести в Task 1).
4. **Create під чернеткою, якої вже немає** (видалена через 7 днів, скасована, уже створена, чужа). Задача не створюється, відповідь — `Draft not found. Send the text again.` (тести в Task 2 і Task 3).
5. **HTML у тексті** (`<b>`, `&`) показується в чернетці буквально (тест у Task 3).

---

### Task 1: Розбір повідомлення на чернетку

**Files:**
- Create: `app/modules/telegram/quick_add.py`
- Test: `tests/test_telegram_quick_add.py`

**Interfaces:**
- Consumes: `parse_add(text, now) -> NewTask`, `AddCommandError` з `app/modules/telegram/add_command.py`; `TITLE_MAX` з `app/modules/tasks/schemas.py`.
- Produces:
  ```python
  @dataclass(frozen=True)
  class QuickDraft:
      title: str
      description: str | None
      priority: int
      due_at: datetime | None  # aware, in the user's zone, as parse_add gives it

  def draft_from_text(text: str, now: datetime, *, forwarded: bool) -> QuickDraft
  # Raises AddCommandError only when not forwarded (the user's own text).
  ```

Правила:
- Перший непорожній рядок (після `strip`) йде в `parse_add`.
- **Назва.** Береться з `parse_add`. Якщо назва порожня (лише дата, час чи пріоритет), назвою стає весь рядок, а дати й пріоритету немає. Назву довшу за `TITLE_MAX` обрізаємо: перші `TITLE_MAX - 1` символів і `…`. Розбір при цьому лишається.
- **Опис.** Усі рядки після першого (з `strip` по краях). Якщо назву обрізано, в опис іде весь текст. Якщо опису немає, `None`.
- **Помилки.** `AddCommandError` невірної дати чи пріоритету: для власного тексту прокидаємо (`/add` поводиться так само), для пересланого назвою стає весь рядок без розбору.

- [ ] **Step 1: Write the failing tests** (`NOW = datetime(2026, 12, 14, 10, 0, tzinfo=ZoneInfo("Europe/Kyiv"))`):
  - `test_plain_text_is_the_title`: `"Buy milk"` → `QuickDraft("Buy milk", None, 3, None)`.
  - `test_first_line_is_parsed_like_add`: `"Write report !1 tomorrow 18:00"` → title `"Write report"`, priority 1, `due_at == datetime(2026, 12, 15, 18, 0, tzinfo=KYIV)`.
  - `test_other_lines_are_the_description`: `"Call Ann\n\nAbout the contract\nand the dates"` → title `"Call Ann"`, description `"About the contract\nand the dates"`.
  - `test_long_first_line_is_cut_and_kept_in_the_description`: `"x" * 250` → `len(title) == 200`, `title.endswith("…")`, `description == "x" * 250`.
  - `test_only_a_date_is_the_title`: `"tomorrow 18:00"` → title `"tomorrow 18:00"`, `due_at is None`, priority 3.
  - `test_bad_date_in_own_text_is_an_error`: `"Pay rent 31.02"` → `pytest.raises(AddCommandError, match="31.02")`.
  - `test_bad_date_in_forwarded_text_is_kept_as_text`: `draft_from_text("Pay rent 31.02", NOW, forwarded=True)` → title `"Pay rent 31.02"`, `due_at is None`.
  - `test_forwarded_text_is_parsed_too`: `draft_from_text("Standup tomorrow 10:00\nZoom link", NOW, forwarded=True)` → title `"Standup"`, due `2026-12-15 10:00` Kyiv, description `"Zoom link"`.
- [ ] **Step 2: Run — expect FAIL** (`ModuleNotFoundError`). Run: `pytest tests/test_telegram_quick_add.py -q`
- [ ] **Step 3: Implement** `QuickDraft` і `draft_from_text` в `app/modules/telegram/quick_add.py` (чистий модуль, без БД).
- [ ] **Step 4: Run — expect PASS**; `ruff check . && mypy app`.
- [ ] **Step 5: Commit** `Telegram: parse a message into a task draft (#203)`

---

### Task 2: Чернетки в базі

**Files:**
- Modify: `app/modules/telegram/models.py` (модель `TaskDraft`)
- Create: `migrations/versions/<rev>_create_telegram_task_drafts.py` (`down_revision = "f7b9d1e3a5c8"`)
- Modify: `app/modules/telegram/service.py`
- Test: `tests/test_telegram_quick_add.py`, `tests/test_migrations.py` (лише якщо наявний тест `alembic check` не покриває нову таблицю — він покриває)

**Interfaces:**
- Consumes: `QuickDraft` (Task 1); `task_service.create_task`, `task_service.NoRoomAtEnd`; `description_check` з `app/core/limits.py` (#253).
- Produces:
  ```python
  class TaskDraft(Base):  # __tablename__ = "telegram_task_drafts"
      id: int                       # PK
      user_id: int                  # FK users.id ON DELETE CASCADE, indexed with created_at
      chat_id: int                  # BigInteger
      source_message_id: int        # BigInteger: the message the draft was made from
      title: str                    # String(200)
      description: str | None       # Text, description_check("telegram_task_drafts")
      priority: int                 # SmallInteger
      due_at: datetime | None       # DateTime(timezone=True)
      created_at: datetime          # server_default now()

  DRAFT_TTL = timedelta(days=7)

  async def save_draft(session, user_id: int, chat_id: int, source_message_id: int, draft: QuickDraft) -> TaskDraft
  # Stores it (due_at in UTC) and deletes this user's drafts older than DRAFT_TTL. Does not commit.

  async def create_from_draft(session, user_id: int, draft_id: int) -> tuple[Task, TaskDraft] | None
  # SELECT ... FOR UPDATE the user's draft; None if there is none.
  # Creates the task (title, description, priority, due_at) and deletes the draft. Does not commit.
  # Raises task_service.NoRoomAtEnd as add_task does (the draft stays).

  async def drop_draft(session, user_id: int, draft_id: int) -> bool
  # Deletes the user's draft; False if there was none. Does not commit.
  ```

- [ ] **Step 1: Write the failing tests** (фікстури `sessions` / `kyiv_user` / `other_user`, як у `tests/test_telegram_commands.py`):
  - `test_create_from_draft_creates_the_task_once`: `save_draft` → `create_from_draft` повертає задачу з тими самими title, description, priority і `due_at` (в UTC). Друге `create_from_draft` з тим самим id повертає `None`. Задач рівно 1.
  - `test_drop_draft`: `drop_draft` → `True`, потім `create_from_draft` → `None`, задач 0; повторне `drop_draft` → `False`.
  - `test_drafts_are_the_users_own`: чернетка `kyiv_user`; `create_from_draft(other_user, id)` і `drop_draft(other_user, id)` → `None` / `False`, чернетка лишається.
  - `test_old_drafts_are_dropped_when_a_new_one_is_saved`: чернетці через SQL ставимо `created_at = now() - interval '8 days'`. Після нового `save_draft` старої немає, а чернетка іншого користувача того самого віку лишається.
  - `test_concurrent_creates_make_one_task`: дві сесії одночасно викликають `create_from_draft` для однієї чернетки (`asyncio.gather`, кожна зі своїм `commit`). Рівно одна отримує задачу, інша — `None`, задач 1.
- [ ] **Step 2: Run — expect FAIL.** Run: `pytest tests/test_telegram_quick_add.py -q`
- [ ] **Step 3: Implement** модель, міграцію (у `downgrade` прибрати таблицю) і три функції. Індекс `ix_telegram_task_drafts_user_created (user_id, created_at)`.
- [ ] **Step 4: Run — expect PASS**: `pytest tests/test_telegram_quick_add.py tests/test_migrations.py -q`. Тест `alembic check` у `test_migrations.py` має пройти без розбіжностей. Потім `alembic upgrade head`, `downgrade -1`, `upgrade head` на dev-базі.
- [ ] **Step 5: Commit** `Telegram: task drafts in the database (#203)`

---

### Task 3: Чернетка в боті й кнопки Create / Cancel

**Files:**
- Modify: `app/modules/telegram/bot.py`
- Modify: `tests/telegram_fake.py`:
  - `SetMessageReaction` і `EditMessageText` повертають `True` / повідомлення;
  - `message_update` отримує `forwarded: bool = False` (ставить `forward_origin=MessageOriginHiddenUser(...)`) і `caption: str | None`;
  - `callback_update` отримує `reply_to_message_id: int | None`.
- Test: `tests/test_telegram_commands.py` (змінити `test_unknown_text`), нові тести в `tests/test_telegram_quick_add.py`

**Interfaces:**
- Consumes: `draft_from_text` (Task 1); `save_draft`, `create_from_draft`, `drop_draft` (Task 2); наявні `Reply`, `_esc`, `_weekday`, `_edit`, `LIST_FULL`, `NOT_LINKED`, `UNKNOWN`.
- Produces:
  ```python
  DRAFT_GONE = "Draft not found. Send the text again."
  CANCELLED = "Cancelled."
  CREATED_REACTION = "👍"

  def draft_text(draft: QuickDraft) -> str     # HTML; due_at as parsed, in the user's zone
  def draft_markup(draft_id: int) -> InlineKeyboardMarkup  # one row: "✅ Create" qd:<id>:c, "Cancel" qd:<id>:x
  async def draft_reply(session, user_id: int, message: Message) -> Reply
  ```

Тексти:
- **Чернетка:**
  ```
  📝 <b>New task?</b>
  <b>{title}</b>
  <i>P{priority} · due {weekday} {HH:MM}</i>
  ```
  Частини `due …` немає, якщо немає дати. Якщо є опис, рядок `<i>…</i>` закінчується на ` · with a description`.
- **Після Create** повідомлення редагується, кнопки зникають:
  ```
  ✅ Created: <b>{title}</b>
  <i>P{priority} · due … · #{id}</i>
  ```
  Рядок з деталями — той самий, що в `add_reply` (винести спільний хелпер `_task_details(task, due_at)`). Відповідь на натискання — `Created`.
- **Після Cancel** повідомлення редагується на `CANCELLED`.
- **Чернетки немає** (і Create, і Cancel): відповідь на натискання — `DRAFT_GONE`, повідомлення не змінюється.
- **Немає місця в кінці списку:** `LIST_FULL` новим повідомленням, чернетка лишається.

- [ ] **Step 1: Write the failing tests** (через `feed`, прив'язаний користувач, як `linked` у `test_telegram_commands.py`):
  - `test_text_gets_a_draft_and_creates_nothing`: `"Write report !1 tomorrow 18:00"`.
    - Одна відповідь, її текст містить `<b>Write report</b>` і `P1 · due`.
    - Кнопки `[("✅ Create", "qd:<id>:c"), ("Cancel", "qd:<id>:x")]`.
    - `reply_parameters.message_id == 1`, тобто це reply на вихідне повідомлення.
    - Задач 0.
  - `test_forwarded_message_gets_a_draft`: `forwarded=True`, текст `"Standup notes\nline 2"` → чернетка з `with a description`.
  - `test_caption_gets_a_draft`: повідомлення без `text`, з `caption="Receipt"` → чернетка `Receipt`.
  - `test_create_makes_the_task_reacts_and_edits_the_draft`:
    - натискання `qd:<id>:c` під повідомленням з `reply_to_message_id=1`;
    - є задача з назвою чернетки;
    - є `SetMessageReaction(chat_id=777, message_id=<source_message_id>, reaction=[ReactionTypeEmoji(emoji="👍")])`;
    - є `EditMessageText`, що починається з `✅ Created: <b>`;
    - відповідь на натискання — `Created`.
  - `test_second_create_makes_no_duplicate`: два натискання `qd:<id>:c` → задач 1, друга відповідь `DRAFT_GONE`.
  - `test_cancel_creates_nothing`: `qd:<id>:x` → задач 0, повідомлення відредаговано на `Cancelled.`; далі `qd:<id>:c` → `DRAFT_GONE`.
  - `test_a_failed_reaction_still_creates`: фейк кидає `TelegramBadRequest` на `SetMessageReaction` → задача є, а повідомлення відредаговано.
  - `test_bad_date_in_text_replies_the_parser_error`: `"Pay rent 31.02"` → відповідь містить `31.02`, чернеток 0.
  - `test_draft_escapes_html`: `"<b>x</b> & y"` → відповідь містить `&lt;b&gt;x&lt;/b&gt; &amp; y`.
  - `test_group_text_is_ignored`: `chat_type="group"` → бот нічого не надсилає, чернеток 0.
  - `test_text_needs_a_linked_account`: неприв'язаний користувач → `NOT_LINKED`, чернеток 0.
  - Змінити `test_unknown_text`: `"/nope"` → `UNKNOWN`; стікер (повідомлення без `text` і `caption`) → `UNKNOWN`; `"hello"` тепер дає чернетку (окремий assert).
- [ ] **Step 2: Run — expect FAIL.** Run: `pytest tests/test_telegram_quick_add.py tests/test_telegram_commands.py -q`
- [ ] **Step 3: Implement.**
  - **`on_other`:** текст, що починається з `/`, або повідомлення без `text` і `caption` → `UNKNOWN`, як зараз. Інакше `draft_reply` → `message.answer(..., reply_parameters=ReplyParameters(message_id=message.message_id, allow_sending_without_reply=True))`.
  - **`forwarded`:** `message.forward_origin is not None`.
  - **Час:** `now` для розбору — `service.user_now(session, user_id)`. Дата в тексті «Created» — `task.due_at` у поясі користувача (`now.tzinfo`), бо в базі вона в UTC.
  - **`on_button`:** новий regex `_DRAFT_DATA = re.compile(r"qd:(\d{1,18}):([cx])")` перед гілкою `done`, обробник `on_draft` за зразком `on_snooze`: commit, потім `callback.answer`, потім edit і реакція в `suppress(TelegramAPIError)`.
- [ ] **Step 4: Run — expect PASS**; `pytest tests/test_telegram*.py -q`, `ruff check . && ruff format --check . && mypy app`.
- [ ] **Step 5: Commit** `Telegram: a message becomes a task draft with Create and Cancel (#203)`

---

### Task 4: Довідка, README і повна перевірка

**Files:**
- Modify: `app/modules/telegram/bot.py` (`HELP`: рядок `Send or forward any text - I'll offer it as a task`)
- Modify: `README.md`, розділ «Telegram-бот»: абзац про швидке додавання (текст, переслане, підпис; Create / Cancel; реакція 👍 замість ✅ і чому; чернетки живуть 7 днів)
- Test: наявний тест `HELP`, якщо він порівнює текст, оновити.

- [ ] **Step 1:** Оновити `HELP` і README.
- [ ] **Step 2: Повна перевірка:**
  - `ruff check . && ruff format --check . && mypy app`;
  - `pytest -q`. Відомий локальний flaky: `test_candidates_read_only_the_next_day_through_an_index` (#274), окремо він проходить;
  - фронтенд не змінюється.
- [ ] **Step 3:** Жива перевірка з тестовим ботом (`python -m app.bot`), якщо `.env` має токен тестового бота:
  - текст, переслане і фото з підписом → чернетки;
  - Create → задача на сайті, 👍 на вихідному повідомленні;
  - друге натискання → `Draft not found…`;
  - Cancel.

  Якщо токена немає, цей крок робить користувач.
- [ ] **Step 4: Commit** `Docs: quick add from a message in the bot (#203)`
