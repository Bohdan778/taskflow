# Переробка трекера звичок: план реалізації

> **Для агентів:** виконувати скілом `executing-plans` або `subagent-driven-development`, задача за задачею, TDD (`test-driven-development`), перед кожним PR — `verification-before-completion`, після пушу — `requesting-code-review`.

**Мета:** одна сторінка `/habits` з вкладками Today, Week, History; частота, час доби, колір, іконка, редагування, архів і кількісні цілі.

**Специфікація:** [#263](https://github.com/Bohdan778/taskflow/issues/263) (етапи, критерії приймання), макети — полотно «Звички в taskflow: три варіанти».

**Архітектура:** нові поля живуть у `habits`, логіка — в `app/modules/habits/` (`service.py`, `streaks.py`, новий `schedule.py`). Ті самі функції сервісу викликатимуть бот (#201) і роутер. Frontend бере все з `GET /habits`, нічого не рахує сам, крім підсумків вкладки Week (етап 2).

**Стек:** FastAPI, SQLAlchemy 2 async, Alembic, PostgreSQL; React, TanStack Query, shadcn/ui, Vitest.

## Глобальні обмеження

- Один PR на одну задачу, гілка `feature/263-<назва>`. PR, що не закриває issue, пише `Part of #263`; останній PR етапу 3 — `Closes #263`.
- Схема БД лише через Alembic; NOT NULL до `habits` — у три кроки (nullable, backfill, NOT NULL).
- Наявні звички після міграції рахуються так само: `frequency_type = daily`, `time_of_day = anytime`, без кольору й іконки, `sort_order` за id.
- Дні — дні користувача (`user_service.today`), тиждень — з понеділка по неділю, як у календарі (`mondayOf` у `frontend/src/features/calendar/dates.ts`).
- Маска днів: біт 0 — понеділок … біт 6 — неділя (`date.weekday()`).
- Колір і іконка — лише зі сталих списків (`HabitColor`, `HabitIcon` у `models.py`; значення лише додаються), щоб обидві теми мали контраст і frontend мав іконку для кожного значення.
- PATCH-поля, які не можна очистити, не nullable в OpenAPI (`not_null`, `tests/test_openapi_patch_nullability.py`).

## Рішення щодо відкритих питань #263

Взято запропоновані в issue варіанти, поки Богдан не скаже інакше:

1. Серія для `weekly_count` рахується в тижнях, де ціль виконано. Поточний тиждень, доки він не скінчився, серію не обриває.
2. «Заморозку» серії не робимо в цьому issue.
3. Кількісна звичка — будь-яка звичка з `target > 1` (етап 3), окремого типу немає.

## Етап 1. Today і фундамент

### PR 1. Поля звички, міграція, редагування (`feature/263-habit-fields`)

Файли: `app/modules/habits/models.py`, `schemas.py`, `service.py`, `router.py`; міграція `migrations/versions/c7e1a3f5b9d2_habit_schedule_and_look.py`; `tests/test_habits.py`, `tests/test_habit_fields.py`, `tests/test_migrations.py`, `tests/test_openapi_patch_nullability.py`; `frontend/openapi.json`, `frontend/src/lib/api/schema.d.ts`.

- Колонки `habits`: `color` String(16) NULL, `icon` String(32) NULL, `frequency_type` enum `habit_frequency` (`daily`, `weekly_count`, `weekdays`) NOT NULL, `frequency_value` SmallInteger NULL, `time_of_day` enum `habit_time_of_day` (`morning`, `evening`, `anytime`) NOT NULL, `sort_order` Integer NOT NULL, `archived_at` timestamptz NULL.
- CHECK `ck_habits_frequency`: `daily` — значення NULL; `weekly_count` — 1..6; `weekdays` — 1..127.
- Індекс `(user_id, sort_order)` для списку.
- `POST /habits` приймає нові поля, `HabitRead` їх віддає. Нова звичка стає в кінець: `sort_order = max + 1` серед звичок користувача.
- `PATCH /habits/{id}` (`HabitUpdate`): `name`, `description`, `color`, `icon`, `time_of_day`, `frequency_type` разом з `frequency_value`. Частоту надсилають парою; лише одне з двох — 422. `name`, `time_of_day`, `frequency_type` не можна null. Рядок блокується `FOR NO KEY UPDATE`, як у `update_project`; відмітки (FOR KEY SHARE) не чекають на редагування.
- `GET /habits` сортує за `sort_order`, далі `id`.

Тести: створення з усіма полями і без них (значення за замовчуванням), неузгоджена частота (422 на POST і PATCH), PATCH кожного поля, null для не-nullable (422), чужа звичка (404), порядок списку; міграція на БД з наявними звичками (backfill, порядок за id, downgrade).

### PR 2. Серії за частотою і дані для Today (`feature/263-habit-streaks-today`)

Файли: `app/modules/habits/streaks.py`, новий `schedule.py`, `service.py`, `schemas.py`, `router.py`; `tests/test_habit_streaks.py` (чисті функції), `tests/test_habits.py`.

- `calculate_streaks(log_dates, today, schedule)`, де `schedule` — `HabitSchedule(frequency_type, frequency_value)`:
  - `daily` — як зараз;
  - `weekdays` — рахуються лише дні з розкладу; день поза розкладом серію не обриває і не додає; сьогодні, ще не відмічене, не обриває;
  - `weekly_count` — серія в тижнях (пн–нд) з `>= N` відміток; поточний тиждень, доки ціль не виконана, не обриває.
- `GET /habits?date=YYYY-MM-DD` (за замовчуванням сьогодні користувача) — у кожної звички `day`: `date`, `scheduled` (чи день у розкладі; для `weekly_count` — завжди так), `done`, `week_done` (відмітки за тиждень цього дня), `week_target` (`7`, кількість днів маски або `N`).
- Функція сервісу `habits_for_day(session, user_id, day)` — те саме, що бачить Today; її ж викличе бот (#201).
- `GET /habits/{id}/stats` і аналітика (`habit_streaks`) рахують серії з частотою.

Тести: межі тижня (неділя→понеділок), сьогодні не відмічене, маска Пн–Пт через вихідні, тиждень з 2 з 3, часовий пояс (`fixed_clock`), відмітка у вихідний для Пн–Пт.

### PR 3. Вкладка Today, діалог звички, Undo (`feature/263-habits-today-tab`)

Файли: `frontend/src/features/habits/` — `habits-page.tsx` (вкладки, `?tab=`), новий `today-tab.tsx`, `habit-dialog.tsx` (створення і редагування), новий `habit-look.tsx` (палітра й іконки), новий `undo-toast.tsx`, `api.ts` (`useUpdateHabit`), тести поруч.

- Вкладки Today і Week; Week поки що — наявні картки тижня (етап 2 замінить її таблицею).
- Today: прогрес дня («2 of 4 done today»), групи Morning / Evening / Anytime, рядок звички (колір, іконка, назва, частота, серія, сім крапок тижня, велика кнопка відмітки), звички поза розкладом — окремо, «Not today».
- Після відмітки чи скасування — тост з Undo (5 секунд), без підтверджень.
- Діалог: назва, опис, частота (щодня / N разів на тиждень / дні тижня), час доби, колір, іконка; той самий діалог редагує звичку з меню рядка.

Тести (Vitest): групи і прогрес, «Not today», відмітка і Undo, створення і редагування з частотою, помилки. Перевірка в браузері — `playwright-cli`, світла й темна тема, ширина телефона.

## Етап 2. Week (PR 4, `feature/263-habits-week-tab`)

- Backend: `PATCH /habits/{id}` приймає `archived` (true/false → `archived_at`); `GET /habits?archived=true`; `PUT /habits/order` з повним списком id (як `test_task_reorder`), під `_lock_habit_list`, що вже бере створення; перенумеровує весь список.
- Frontend: таблиця звички × дні, підсумки по днях і звичках, навігація по тижнях, перетягування рядків (dnd-kit, як на дошці задач), меню рядка, архів з відновленням.

## Етап 3. History і кількісні цілі

### PR 5. Кількісні цілі (`feature/263-habit-targets`)
- `habit_logs.count` (NOT NULL у три кроки, backfill 1), `habits.target` (так само, 1). День зараховано, коли `count >= target`. `POST /habits/{id}/logs` додає 1 до `count`, `DELETE` віднімає 1 і видаляє рядок на нулі; серії й `day` рахують зараховані дні.

### PR 6. History (`feature/263-habits-history-tab`, `Closes #263`)
- `GET /habits/{id}/history?from=&to=` — дні з кількістю; теплокарта 20 тижнів з таблицею-альтернативою, відсоток за 30 днів, поточна й найдовша серія; аналітика враховує частоту й цілі.

## Фокус рев'ю

- Наявні звички після міграції (серії й список як до неї).
- Тиждень і часовий пояс: відмітка о 00:30 за Києвом у неділю/понеділок.
- Редагування частоти зі старими відмітками: серія перераховується за новим розкладом.
- Гонки: PATCH паралельно з видаленням і відміткою.
- Доступність: колір ніде не єдиний носій значення.
