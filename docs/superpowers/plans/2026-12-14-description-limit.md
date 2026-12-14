# Ліміт довжини описів задач, звичок і подій (#253) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Опис задачі, звички, події (і проєкту) не довший за `DESCRIPTION_MAX = 5000` символів. API дає 422, база тримає CHECK, форми на сайті кажуть про ліміт до відправки.

**Architecture:**
- **Одне значення в одному місці.** `app/core/limits.py` задає `DESCRIPTION_MAX` і тип `Description`, а схеми задач, звичок, подій і проєктів беруть їх звідти. Проєкти вже мали 5000 (`projects/schemas.py`); тепер це одна константа.
- **Обмеження в базі.** Міграція додає CHECK `char_length(description) <= 5000` на чотири таблиці. Тоді код, що пише в обхід схем (бот через `task_service.create_task`, #203), теж не перевищить ліміт.
- **Форми на сайті.** Вони перевіряють довжину так само, як уже перевіряє діалог проєкту, і беруть ліміт зі спільної `frontend/src/lib/limits.ts`.

**Tech Stack:** FastAPI + Pydantic v2, SQLAlchemy async + Alembic, PostgreSQL, React + shadcn (base-nova), vitest.

**Spec:** issue #253 (`gh issue view 253`).

## Global Constraints

- **Ліміт:** `DESCRIPTION_MAX = 5000` символів (code points: Python `len`, Postgres `char_length`, у JS `[...text].length`). Issue каже «наприклад 10 000». 5000 узято, бо це вже ліміт опису проєкту, і пересланий з Telegram текст (≤ 4096) в нього вкладається.
- **Задовгий опис дає 422** у форматі помилок API (`error.code = "validation_error"`, `details[].loc = ["body", "description"]`).
- **Обмеження в БД** робиться міграцією. Таблиці й назви CHECK:
  - `tasks` — `ck_tasks_description_length`;
  - `habits` — `ck_habits_description_length`;
  - `schedule_events` — `ck_schedule_events_description_length`;
  - `projects` — `ck_projects_description_length`.
- **Довші описи, що вже є в базі.** Міграція їх не обрізає, а зупиняється з повідомленням, де і скільки таких рядків. Так само робить міграція перекриття подій (`test_overlap_migration_stops_on_existing_overlaps`): дані користувача мовчки не втрачаються.
- **Поза задачею:** ліміт тіла запиту лишається в #235 (Caddy).
- `category` у фільтрі задач уже обмежена `CATEGORY_MAX` і змін не потребує.
- Тексти помилок на сайті англійською, як у діалозі проєкту: `Keep the description to 5000 characters.`

## Review Focus

1. **Опис рівно на межі.** 5000 символів проходить через усі чотири API і через CHECK. 5001 дає 422. Емодзі рахується як один символ і в API, і в БД, і на сайті (тест у Task 1 і Task 3).
2. **Оновлення без опису.** `PATCH` задачі чи події з іншими полями працює й тоді, коли в базі вже лежить опис рівно на 5000, а `description: null` його очищає (тест у Task 1).
3. **Запис в обхід схем.** `task_service.create_task` з описом на 5001 символ падає на CHECK, а не зберігає його (тест у Task 2).
4. **Міграція на базі з задовгим описом** зупиняється з повідомленням, яке називає таблицю й кількість рядків, і нічого не змінює. На чистій базі вона проходить, і `downgrade` прибирає CHECK (тест у Task 2).
5. **Форма з задовгим описом** не відправляє запит і показує помилку біля поля. Якщо 422 прийшов від сервера, його повідомлення теж видно біля поля (тест у Task 3).

---

### Task 1: Ліміт в API

**Files:**
- Create: `app/core/limits.py`
- Modify:
  - `app/modules/tasks/schemas.py` (create, update);
  - `app/modules/habits/schemas.py` (create, update);
  - `app/modules/schedule/schemas.py` (create, update);
  - `app/modules/projects/schemas.py` (замість локального `DESCRIPTION_MAX`).
- Test: `tests/test_description_limit.py` (новий)

**Interfaces:**
- Produces:
  ```python
  # app/core/limits.py
  DESCRIPTION_MAX = 5000  # characters (code points) of a task, habit, event or project description
  Description = Annotated[str, StringConstraints(max_length=DESCRIPTION_MAX)]
  ```
  Схеми: `description: Description | None = None` (у схемах оновлення ті самі `None`-семантики, що й зараз).

- [ ] **Step 1: Write the failing tests** (`tests/test_description_limit.py`)
  - Параметризація по чотирьох ресурсах з тілом створення:
    - `("/api/v1/tasks", {"title": "T"}, 200)`;
    - `("/api/v1/habits", {"name": "H"}, 201)`;
    - `("/api/v1/schedule", {"title": "E", "start_time": …, "end_time": …}, 201)`;
    - `("/api/v1/projects", {"name": "P"}, 201)`.
  - `test_description_at_the_limit_is_saved`: `"d" * 5000` → очікуваний статус; `GET` повертає той самий опис.
  - `test_description_over_the_limit_is_refused`: `"d" * 5001` → 422, `body["error"]["code"] == "validation_error"`, `["body", "description"]` у `loc` деталей.
  - `test_limit_counts_characters_not_bytes`: `"🙂" * 5000` → збережено; `"🙂" * 5001` → 422.
  - `test_update_over_the_limit_is_refused`: `PATCH` задачі, звички, події, проєкту з `"d" * 5001` → 422, опис у базі не змінився.
  - `test_update_of_other_fields_keeps_a_description_at_the_limit`: задача з описом на 5000, `PATCH {"title": "New"}` → 200. Потім `PATCH {"description": null}` → 200 і опис `None`.

- [ ] **Step 2: Run — expect FAIL**
  Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_description_limit.py -q`
  Expected: тести «over the limit» FAIL (200/201 замість 422), решта PASS.

- [ ] **Step 3: Implement** `app/core/limits.py` і `Description` у схемах. `projects/schemas.py` імпортує спільний `DESCRIPTION_MAX` і `Description`.

- [ ] **Step 4: Run — expect PASS**; також `pytest tests/test_tasks.py tests/test_task_fields.py tests/test_habits.py tests/test_habit_fields.py tests/test_schedule.py tests/test_projects.py -q`.

- [ ] **Step 5:** `python -m scripts.export_openapi frontend/openapi.json`, потім `cd frontend && npm run gen:api`. У схемі тепер видно `maxLength: 5000`. CI перевіряє, що `openapi.json` збігається з API.

- [ ] **Step 6: Commit** `API: descriptions up to 5000 characters (#253)`

---

### Task 2: CHECK у базі

**Files:**
- Create: `migrations/versions/<rev>_description_length_checks.py`, `down_revision = "e5a7c9b1d3f6"` (поточна голова; перевір `alembic heads`).
- Modify: `__table_args__` у `app/modules/tasks/models.py`, `app/modules/habits/models.py`, `app/modules/schedule/models.py`, `app/modules/projects/models.py`. Назви CHECK — з Global Constraints, умова `description IS NULL OR char_length(description) <= {DESCRIPTION_MAX}`.
- Test:
  - `tests/test_migrations.py` (патерн `scratch_db`, `alembic`, `run_sql`);
  - `tests/test_description_limit.py`.

**Interfaces:**
- Consumes: `DESCRIPTION_MAX` (Task 1).

- [ ] **Step 1: Write the failing tests**
  - `test_description_check_rejects_a_write_past_the_schemas` (`test_description_limit.py`): `task_service.create_task(session, user_id, title="T", description="d" * 5001)` → `pytest.raises(IntegrityError)`; рядка немає.
  - `test_description_migration_adds_checks` (`test_migrations.py`):
    - на `scratch_db` до `upgrade head`;
    - `INSERT` у `tasks` з `repeat('d', 5001)` падає з `ck_tasks_description_length`;
    - `downgrade -1` → той самий `INSERT` проходить.
  - `test_description_migration_stops_on_existing_long_descriptions`:
    - `upgrade` до `e5a7c9b1d3f6`, задача з `repeat('d', 5001)`;
    - `upgrade head` падає, у `stderr` є `tasks` і `1`;
    - опис лишився на 5001 символ.

- [ ] **Step 2: Run — expect FAIL**
  Run: `/c/taskflow/venv/Scripts/python.exe -m pytest tests/test_description_limit.py tests/test_migrations.py -q -k description`
  Expected: FAIL (CHECK ще немає).

- [ ] **Step 3: Implement**
  - Міграція:
    - для кожної таблиці `SELECT count(*) … WHERE char_length(description) > 5000`;
    - якщо хоч одна не нуль — `raise RuntimeError` з переліком `table: N rows` і порадою скоротити описи;
    - інакше `op.create_check_constraint` на чотири таблиці; `downgrade` їх прибирає.
  - CHECK також у моделях.

- [ ] **Step 4: Run — expect PASS**; `alembic upgrade head`, `downgrade -1`, `upgrade head` на локальній БД.
  Якщо локальна БД має задовгі описи (тест з issue на 50 МБ), міграція зупиниться: скороти їх вручну і запусти знову. Це і є перевірка повідомлення.

- [ ] **Step 5: Commit** `Database: description length checks (#253)`

---

### Task 3: Форми на сайті

**Files:**
- Create: `frontend/src/lib/limits.ts`
- Modify:
  - `frontend/src/features/tasks/task-details-sheet.tsx`;
  - `frontend/src/features/habits/habit-dialog.tsx`;
  - `frontend/src/features/calendar/event-dialog.tsx`;
  - `frontend/src/features/projects/project-dialog.tsx` (бере спільну константу замість своєї).
- Test: поруч, у наявних `*.test.tsx` цих форм.

**Interfaces:**
- Produces:
  ```ts
  // frontend/src/lib/limits.ts
  export const DESCRIPTION_MAX = 5000
  /** The description's error, or undefined: counted in characters, as the server does. */
  export function descriptionError(text: string): string | undefined
  // "Keep the description to 5000 characters." when [...text].length > DESCRIPTION_MAX
  ```

- [ ] **Step 1: Write the failing tests**, для кожної з трьох форм (задача, звичка, подія):
  - `refuses a description over 5000 characters`: вставити `"d".repeat(5001)` (через `user.paste`, не `type`, щоб тест не тривав вічно) і зберегти. Запиту немає, поле `aria-invalid="true"`, опис поля — `Keep the description to 5000 characters.`
  - `saves a description of exactly 5000 characters`: запит відправлено з цим описом.
  - Для задачі: `shows the server's description error next to the field`. На 422 з `loc: ["body","description"]` повідомлення сервера видно біля поля опису.
  - Для проєкту наявні тести мають пройти без змін.

- [ ] **Step 2: Run — expect FAIL**
  Run: `cd frontend && npx vitest run src/features/tasks src/features/habits src/features/calendar src/features/projects`

- [ ] **Step 3: Implement**
  - `descriptionError` у `validate` кожної форми.
  - `Field data-invalid` + `aria-invalid` + `FieldError` для поля опису, як у полях назви (скіли `shadcn`, `ui-ux-pro-max`).
  - 422 сервера для `description` показувати так, як ці форми вже показують серверні помилки інших полів.
  - `maxLength` на textarea не ставимо: вставлений довгий текст мовчки обрізався б, а помилка біля поля чесніша.

- [ ] **Step 4: Run — expect PASS**; `npm run lint && npx tsc -b && npx vitest run --maxWorkers=3`.

- [ ] **Step 5: Перевірка в браузері** (`playwright-cli` з тимчасової теки): задача й подія з описом на 5001 символ показують помилку в світлій і темній темі; консоль без помилок.

- [ ] **Step 6: Commit** `Frontend: description limit in task, habit and event forms (#253)`

---

### Task 4: Документація

**Files:**
- Modify: `README.md` (розділ про API чи валідацію: ліміт описів 5000 символів, CHECK у БД, поведінка міграції на задовгих описах)

- [ ] **Step 1:** Оновити README.
- [ ] **Step 2:** Повна перевірка: `ruff check . && ruff format --check . && mypy app`, `pytest -q`, фронтенд `npm run lint && npx tsc -b && npx vitest run --maxWorkers=3`.
- [ ] **Step 3: Commit** `Docs: description length limit (#253)`
