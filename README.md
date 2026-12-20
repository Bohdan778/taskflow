# TaskFlow

Персональна система управління завданнями, часом і звичками. Зараз це backend на FastAPI і каркас frontend на React (`frontend/`, див. [Frontend](#frontend)); є Telegram-бот: прив'язка акаунта, команди для завдань та розкладу і нагадування (див. [Telegram-бот](#telegram-бот)); події розкладу копіюються в підключений Google Calendar (див. [Google Calendar](#google-calendar)); AI-асистент запланований (див. [PLAN.md](PLAN.md)).

Що вже є в API: реєстрація та вхід (JWT), завдання, звички з відмітками й серіями (streaks), події розкладу з перевіркою перетинів, аналітика (поточні підсумки й показники за період).

## Стек

- Python 3.11
- FastAPI + Uvicorn
- SQLAlchemy 2 (async) + asyncpg
- PostgreSQL
- Alembic (міграції)
- Pydantic v2
- Argon2 (паролі) + PyJWT

## Швидкий старт

### 1. Що потрібно встановити

- **Python 3.11+**
- **PostgreSQL** (розроблялось на 16–19): https://www.postgresql.org/download/
- **Git**

Під час встановлення PostgreSQL запам'ятай пароль користувача `postgres`.

### 2. Клонувати репозиторій

```bash
git clone https://github.com/Bohdan778/taskflow.git
cd taskflow
```

### 3. Створити віртуальне середовище та встановити залежності

Windows (PowerShell):

```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

macOS / Linux:

```bash
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

> Якщо PowerShell забороняє запуск скрипта активації:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

### 4. Створити базу даних

```bash
createdb -U postgres taskflow
```

На Windows `createdb` може бути не в `PATH`. Тоді викликай повним шляхом, наприклад:

```powershell
& "C:\Program Files\PostgreSQL\19\bin\createdb.exe" -U postgres taskflow
```

Або створи базу `taskflow` через pgAdmin.

### 5. Налаштувати `.env`

Скопіюй шаблон і заповни значення (`.env` у `.gitignore`, у Git не потрапляє):

```bash
cp .env.example .env      # PowerShell: Copy-Item .env.example .env
```

Обов'язкові змінні: `DATABASE_URL` (`postgresql+asyncpg://postgres:ТВІЙ_ПАРОЛЬ@localhost:5432/taskflow`) і `SECRET_KEY` (мін. 16 символів). Необов'язкові (є значення за замовчуванням): `ENV` (`dev`/`test`/`prod`), `DOMAIN` (ім'я хоста сайту без `https://`, з нього виводяться `CORS_ORIGINS` і `GOOGLE_REDIRECT_URI`; локально порожнє), `ACCESS_TOKEN_EXPIRE_MINUTES` (30), `REFRESH_TOKEN_EXPIRE_DAYS` (14), `CORS_ORIGINS` (через кому, за замовчуванням `https://DOMAIN`, а без `DOMAIN` — `http://localhost:5173`), `REDIS_URL` (брокер фонового worker, за замовчуванням `redis://localhost:6379/0`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` і `CREDENTIALS_ENCRYPTION_KEY` (див. [Google Calendar](#google-calendar)). Ліміти запитів (#236): `RATE_LIMIT_ENABLED` (`true`), `RATE_LIMIT_LOGIN_PER_EMAIL_AND_IP` (5 невдалих спроб входу на email з однієї адреси), `RATE_LIMIT_LOGIN_PER_EMAIL` (50 на email з усіх адрес разом), `RATE_LIMIT_LOGIN_PER_IP` (30 спроб з однієї адреси), `RATE_LIMIT_LOGIN_WINDOW_MINUTES` (15), `RATE_LIMIT_REGISTER_PER_IP` (10), `RATE_LIMIT_REGISTER_WINDOW_MINUTES` (60), `RATE_LIMIT_GOOGLE_PER_USER` (20 початків підключення Google Calendar), `RATE_LIMIT_GOOGLE_WINDOW_MINUTES` (60), `RATE_LIMIT_PASSWORD_CHANGE_PER_USER` (5 спроб зміни пароля на користувача, #237), `RATE_LIMIT_PASSWORD_CHANGE_WINDOW_MINUTES` (15), завантаження файлів `RATE_LIMIT_UPLOAD_PER_USER` (100 на користувача) за `RATE_LIMIT_UPLOAD_WINDOW_MINUTES` (60), а `ATTACHMENTS_MAX_BYTES_PER_USER` (500 МБ) обмежує всі файли одного користувача разом (#241). Лічильники в Redis; понад ліміт API відповідає `429` з `Retry-After`, а якщо Redis недоступний, ліміти пропускаються.

Усі налаштування читаються лише через `app/core/config.py`; решта коду не звертається до `os.environ`.

З `ENV=prod` застосунок не стартує (#231), якщо `SECRET_KEY` — значення з шаблону чи коротший за 32 символи; якщо не задано `DOMAIN` чи `CREDENTIALS_ENCRYPTION_KEY` або `DOMAIN` локальний; якщо в `CORS_ORIGINS` є `*`, `localhost` (чи інша loopback-адреса) або запис без `http://`/`https://`; якщо `GOOGLE_REDIRECT_URI` веде на `localhost`; якщо публічний запис `CORS_ORIGINS` чи `GOOGLE_REDIRECT_URI` починається з `http://`, а не `https://` (#241). `ALGORITHM` у будь-якому середовищі приймає лише `HS256`, `HS384` чи `HS512`. З `ENV=prod` API не віддає `/docs`, `/redoc` і `/openapi.json`. Повідомлення при старті називає всі проблеми одразу. Це стосується всіх процесів, що читають налаштування: API, worker, бота й міграцій. `PASSWORD_HASH_WORKERS` задає кількість потоків хешування паролів, коли контейнер обмежено квотою CPU (`docker --cpus`); без нього кількість рахується з ядер.

Згенерувати `SECRET_KEY`:

```bash
python -c "import secrets; print(secrets.token_hex(32))"
```

Важливо:
- Без обов'язкових змінних застосунок і Alembic не стартують: у повідомленні буде перелік проблемних полів.
- Схема в `DATABASE_URL` має бути саме `postgresql+asyncpg://`.
- Якщо в паролі є спецсимволи (`@`, `:`, `/`, `#`), їх треба закодувати: `@` → `%40`, `:` → `%3A`, `/` → `%2F`, `#` → `%23`.
- Ніколи не коміть `.env` і не публікуй реальні паролі та ключі.

### 6. Застосувати міграції

Команди запускаються з кореня проєкту, з активованим venv:

```bash
alembic upgrade head
```

### 7. Запустити сервер

```bash
uvicorn app.main:app --reload
```

- Swagger UI (інтерактивна документація, лише не з `ENV=prod`): http://localhost:8000/docs
- OpenAPI JSON: http://localhost:8000/openapi.json

### 8. Перевірити, що все працює

Відкрий http://localhost:8000/docs, виконай `POST /api/v1/auth/register`, потім `POST /api/v1/auth/login`. Отриманий токен вставляється в кнопку **Authorize** вгорі сторінки; після цього доступні захищені endpoints (`/api/v1/users/me`, `/api/v1/tasks`, `/api/v1/habits`, `/api/v1/schedule`, `/api/v1/analytics/overview`, `/api/v1/analytics/period`).

Вхід з невідомим email і з неправильним паролем відповідає однаково: 401 «Invalid email or password», і за однаковий час. Email не залежить від регістру: `Bob@example.com` і `bob@example.com` — один акаунт, при реєстрації адреса зберігається в нижньому регістрі, а вхід приймає її в будь-якому (#251). Для невідомого email пароль теж перевіряється, проти Argon2-хешу випадкового пароля, тож за часом відповіді не дізнатися, чи email зареєстрований (#254). Реєстрація на зайнятий email відповідає 409, і це видає, що email зайнятий; так зроблено свідомо, щоб людина знала, що в неї вже є акаунт, а перебір email обмежать ліміти запитів (#236).

Налаштування користувача: `GET`/`PATCH /api/v1/users/me/settings`. Часовий пояс (`timezone`) задається IANA-назвою з урахуванням регістру, наприклад `Europe/Kyiv`. Новий користувач отримує `UTC`; у вебзастосунку пояс видно й можна змінити в **Settings → Time zone** (список IANA-поясів браузера, плюс `UTC` і кнопка «Use this device's time zone»). Дати зберігаються в UTC, а показуються в часовому поясі користувача; усі моменти часу в API (зокрема `created_at`) мають зсув. Робочі години `work_day_start` / `work_day_end` (місцевий час без зсуву, типово `09:00`–`18:00`, кінець пізніше за початок; кінець `00:00` означає кінець дня, тобто опівніч, і дає години `16:00`–`00:00`; нічні години на кшталт `22:00`–`06:00` не підтримуються) і робочі дні `work_days` (ISO: 1 = понеділок … 7 = неділя, типово `[1,2,3,4,5]`).

Вільні слоти: `GET /api/v1/schedule/free-slots?start=…&end=…&min_duration=30`. Повертає проміжки в межах робочих годин і днів користувача (у його часовому поясі, з урахуванням переходу на літній час), не зайняті його подіями, тривалістю щонайменше `min_duration` хвилин (типово 30). `start`/`end` з часовим поясом, діапазон до 31 дня; відповідь в UTC. `work_start` / `work_end` у запиті замінюють збережені години лише для цього запиту. Якщо робочий день закінчується о `00:00`, слоти доходять до опівночі (24:00).

Події за період: `GET /api/v1/schedule?start=…&end=…` повертає лише події, що перетинаються з `[start, end)` (обидві межі необов'язкові; без них — усі події).

Описи (#253): `description` задачі, звички, події та проєкту — до 5000 символів (`DESCRIPTION_MAX` в `app/core/limits.py`); довший дає 422 з `loc: ["body", "description"]`. Символ — кодова точка Unicode, тож емодзі рахується за один, як у Python і PostgreSQL (`char_length`). Ту саму межу тримає CHECK у базі (`ck_<таблиця>_description_length`), тож її не обійде й запис повз API (бот, worker). Форми сайту показують помилку біля поля ще до запиту.

Звички: `POST /api/v1/habits/{id}/logs?log_date=YYYY-MM-DD` відмічає день, `DELETE` на тому ж шляху скасовує відмітку (404 «Mark not found» з кодом `mark_not_found`, якщо дня не відмічено). Якщо звички немає або вона чужа, усі маршрути `/habits/{id}` відповідають 404 з кодом `habit_not_found`, а не `not_found`, як інші ресурси: так клієнт відрізняє видалену звичку від невідміченого дня. Без `log_date` береться «сьогодні» в часовому поясі користувача з налаштувань; від нього ж рахуються серії (`GET /habits/{id}/stats`; `GET /habits` віддає `current_streak` і `longest_streak` кожної звички одним запитом) і заборона відмічати майбутні дні. Повторна відмітка того самого дня дає 409. `logs` у `GET /habits` йдуть за датою (`log_date` за зростанням), у кожної — `count`, кількість відміток дня.

Розклад і вигляд звички (#263): `frequency_type` — `daily` (щодня), `weekly_count` (N разів на тиждень, `frequency_value` від 1 до 6) або `weekdays` (певні дні, `frequency_value` — маска: біт 0 понеділок … біт 6 неділя, тож пн–пт це 31); `time_of_day` — `morning`, `evening` або `anytime`; `color` і `icon` — зі сталих списків (`HabitColor`, `HabitIcon` в `app/modules/habits/models.py`) або `null`. `POST /habits` без них створює щоденну звичку на будь-який час доби. `PATCH /api/v1/habits/{id}` змінює лише надіслані поля; частоту надсилають парою `frequency_type` + `frequency_value` (для `daily` — `null`), інакше 422. `GET /habits` іде в порядку `sort_order` (нова звичка — в кінці).

Кількісні цілі (#263): `target` звички (від 1 до 100, за замовчуванням 1) — скільки відміток потрібно на день; звичка з `target > 1` кількісна (наприклад, 8 склянок води). Кожен `POST /habits/{id}/logs` додає 1 до `count` дня, доки той не дійде до цілі (далі 409); `DELETE` віднімає 1, а на останній відмітці прибирає день (404 `mark_not_found`, якщо відміток немає). День виконано, коли `count >= target`: лише такі дні рахують серії, `day.done` і `week_done`, `/stats` (`total_logs` — виконані дні) та аналітика. Зміна `target` перераховує вже відмічені дні; після зниження цілі `count` дня може бути більшим за неї. У `day` є й `count` — відмітки цього дня (0, якщо немає).

Архів і порядок (#263): `PATCH /habits/{id}` з `"archived": true` архівує звичку (відмітки й серії лишаються, `archived_at` — час архівування), `false` повертає її в кінець списку. `GET /habits` віддає лише активні звички, `GET /habits?archived=true` — архівні. `PUT /api/v1/habits/order` з `{"ids": [...]}` задає порядок активних звичок (204); список має містити кожну активну звичку рівно раз, інакше 409 з кодом `habit_order_stale` (повтор id — 422). Архівні звички йдуть після активних. Огляд аналітики рахує в `habits_total` лише активні звички; у періоді архівна звичка лишається, якщо в ньому має відмітки.

Серії рахуються за частотою: для `weekdays` день поза розкладом серію не обриває і не додає; для `weekly_count` серія — у тижнях (пн–нд), де є щонайменше N відміток; сьогодні (чи поточний тиждень), ще не виконане, серію не обриває. Одиницю серії дає поле `streak_unit` (`day` або `week`) у списку, `/stats` і аналітиці; `best_current_streak` в огляді аналітики порівнює лише серії в днях. `GET /habits?date=YYYY-MM-DD` (за замовчуванням сьогодні користувача) дає кожній звичці `day`: `date`, `scheduled` (чи день у розкладі; `weekly_count` — завжди так), `done`, `week_done` (відмітки в днях розкладу за тиждень цього дня) і `week_target` (7, кількість днів маски або N). Серії від `date` не залежать. Те саме дає сервісна функція `habits_for_day` — для бота.

Історія (#263): `GET /api/v1/habits/history?from=&to=` — активні звички в порядку списку з відмітками за період (`days`: дата й `count`, лише дні з відмітками) і `done_30d` / `due_30d` за останні 30 днів до сьогодні. За замовчуванням період — 20 тижнів, що закінчуються `to` (без нього — сьогодні; від понеділка за 19 тижнів до кінця), найдовший — 53 тижні; інший дає 422 з кодом `history_period`. За 30 днів для `daily` і `weekdays` рахуються дні за розкладом, для `weekly_count` — N відміток на кожен тиждень, що починається в цих днях. Сьогодні (і поточний тиждень) рахується, лише коли виконано; дні до створення звички (або до її першої відмітки, якщо та раніше) не рахуються.

Звички у фронтенді: `/habits` відкривається на вкладці **Today**: звички на сьогодні, згруповані за Morning / Evening / Anytime, прогрес «X of N done today», окремо «Not today» для звичок поза розкладом. У рядку — частота, для `weekly_count` прогрес тижня, поточна серія в днях або тижнях, кнопка відмітки і меню Edit / Archive / Delete. Після відмітки 5 секунд доступна кнопка **Undo** (таймер стоїть, поки на ній курсор чи фокус). Діалог звички задає частоту, дні, час доби, колір та іконку; той самий діалог редагує звичку через `PATCH`. Вкладка **Week** (`/habits?tab=week&to=YYYY-MM-DD`, без `to` — поточний тиждень) — таблиця звичок на тиждень пн–нд: відмітка за будь-який минулий день (дні поза розкладом мають пунктирну рамку, майбутні не відмічаються), прогрес тижня, поточна й найдовша серія, рядок **Done** з кількістю виконаних звичок за день. Previous/Next і **This week** гортають тижні. Рядки переставляються перетягуванням (мишею чи з клавіатури) або пунктами меню Move up / Move down; під таблицею — розгортний розділ **Archived habits** з Restore і Delete. Архівування відбувається одразу, з **Undo**, що повертає звичку на її місце. Кількісна звичка (`target > 1`, поле **Times a day** у діалозі) на Today має лічильник «−  2/8  +» (плюс стоїть на цілі, мінус — на нулі; Undo скасовує крок), а на Week клітинка дня показує кількість і відкриває меню **One more** / **One less**. Виконаним день вважається лише на цілі: так рахують прогрес дня, рядок **Done** і тиждень. Вкладка **History** (`?tab=history`) показує по кожній звичці теплокарту за 20 тижнів (колір звички; у кількісної — насиченість за `count / target`), а перемикач Map / Table — ті самі дні таблицею словами (дні до створення звички чи її першої відмітки порожні, а день без відмітки у звички «N разів на тиждень» — «No mark», не «Not done»); поруч відсоток за 30 днів, поточна й найдовша серії, а для кількісної звички — кнопка +1 на сьогодні.

### Аналітика

`GET /api/v1/analytics/overview` — поточні підсумки, без періоду: задачі всього / виконано (`status = done`) / решта, кількість звичок, найдовша поточна серія серед звичок (до «сьогодні» користувача), події, що починаються в найближчі 7 днів.

`GET /api/v1/analytics/period` — показники за період:
- `?period=week|month|year&date=YYYY-MM-DD`: тиждень (з понеділка), місяць або рік, що містить `date` (типово «сьогодні» користувача);
- `?start=YYYY-MM-DD&end=YYYY-MM-DD`: довільний діапазон, обидва дні включно, до 366 днів.

Інша комбінація параметрів дає 422. Дні рахуються в часовому поясі користувача: період — це проміжок від півночі першого дня до півночі дня після останнього, за місцевим часом.

Історичні показники рахуються з історії статусів (`task_status_history`), а не з поточного статусу, тож пізніше повернення задачі з done минулого не змінює.

| Поле | Формула |
|---|---|
| `tasks.created` | задачі, створені в періоді (`created_at`) |
| `tasks.completed` | задачі, які в періоді хоч раз перейшли в done; кожна рахується один раз |
| `tasks.completion_rate` | частка задач, створених у періоді, які в ньому ж перейшли в done; `null`, якщо створених немає |
| `tasks.overdue` | задачі з `due_at` у періоді (але не пізніше «зараз»), які на момент `due_at` за історією ще були відкриті (todo чи in progress). Виконана або заархівована до `due_at` задача не прострочена; задача, створена вже після свого `due_at`, рахується простроченою |
| `trend` | `created` і `completed` по днях (період до 31 дня) або по тижнях з понеділка (довший; перший тиждень обрізано початком періоду). Задача потрапляє в день свого останнього переходу в done у періоді, тож суми по `trend` дорівнюють `tasks.created` і `tasks.completed` |
| `projects` | `created` і `completed` за поточним проєктом задачі; задачі без проєкту — запис з `project_id: null` в кінці. Суми дорівнюють `tasks.created` і `tasks.completed`; проєкти без задач у періоді не показуються |
| `time_allocation` | хвилини подій розкладу всередині періоду (подія через межу періоду рахується лише своєю частиною), за проєктом задачі події; події без задачі чи проєкту — `project_id: null`. За спаданням хвилин; запис, що округлюється до 0 хвилин, не показується |
| `habits` | для кожної звички: `marks` — виконані дні періоду (відмітки дня досягли `target`); `current_streak` і `longest_streak` — серії до «сьогодні» користувача, як у `GET /habits/{id}/stats` |

### Dashboard

`GET /api/v1/dashboard` — усе для стартової сторінки одним запитом. «Сьогодні» — місцевий день у часовому поясі з налаштувань (від півночі до півночі за місцевим часом). Відкриті задачі — у статусах todo і in progress; архівні не потрапляють нікуди.

| Поле | Що в ньому |
|---|---|
| `date`, `timezone` | «сьогодні» користувача і його часовий пояс |
| `today` | відкриті задачі з `due_at` сьогодні, за часом |
| `overdue` | відкриті задачі з `due_at` до початку сьогодні, від найстаршої |
| `upcoming` | відкриті задачі з `due_at` у 7 днях після сьогодні |
| `events_today` | події, що перетинають сьогоднішній день |
| `upcoming_events` | події, що починаються в тих самих 7 днях після сьогодні |
| `board` | колонки todo, in_progress, done: кількість задач і перші 3 картки в порядку дошки |
| `progress` | `planned` — задачі з `due_at` сьогодні плюс задачі, виконані сьогодні (`completed_at`); `completed` — ті з них, що в done |

Списки задач і `upcoming_events` містять до 10 записів; `total` рахує всі.

Календар у фронтенді: `/calendar?view=day|week|month&date=YYYY-MM-DD`. Дні й години показуються в часовому поясі з налаштувань, тиждень починається з понеділка. Клік по вільній годині (або по числу в місяці, або кнопка **New event**) створює подію, клік по події відкриває редагування й видалення. Поки змінюється час, форма показує події, з якими він перетинається, і підсвічує їх у сітці; подію можна прив'язати до задачі.

Аналітика у фронтенді: `/analytics?period=week|month|year&date=YYYY-MM-DD`, без параметрів — поточний місяць (у часовому поясі з налаштувань). Кнопки Previous/Next і **This month** (week, year) кладуть період в URL, тож **Back** повертає попередній, а зміна Week/Month/Year зберігає обраний день. На екрані: плитки Created, Completed, Completion rate (частка створених у періоді, що виконані в ньому; «—», якщо нічого не створено) і Overdue; графік **Completion trend** (створені й виконані по днях, за рік — по тижнях); **Projects** — виконані з створених по проєктах, задачі без проєкту під «No project»; **Time allocation** — час подій розкладу за проєктом задачі; **Habits** — відмітки кожної звички за період, її поточна й найдовша серія (до сьогодні). Completion trend, Projects і Time allocation мають перемикач Chart/Table з тими самими числами в таблиці. Відмітки звичок рахуються як активність: «No activity in this period» з'являється, лише коли в періоді немає ні задач, ні подій, ні відміток.

### Canvas

Полотна (#215, спека [docs/canvas/spec.md](docs/canvas/spec.md)): API і список полотен (#216), редактор прийде в [#217](https://github.com/Bohdan778/taskflow/issues/217). Полотно не має своїх задач: картка задачі на ньому показує ту саму задачу, що в Tasks, і зберігає лише місце, розмір і шар (`x`, `y`, `width`, `height`, `z`). Видалення задачі прибирає її картки з усіх полотен, видалення полотна задач не чіпає.

| Метод і шлях | Що робить |
|---|---|
| `GET /canvases` | полотна користувача, останні змінені першими: `items_count` і `preview` (до 50 прямокутників нижніх шарів) |
| `POST /canvases` | нове полотно: `name` (1–100 символів), `description`. 201 |
| `GET /canvases/{id}` | `canvas`, `items` за шаром, `connectors`, `tasks` (задача кожної картки, як у `GET /tasks`) |
| `PATCH /canvases/{id}` | `name`, `description` |
| `DELETE /canvases/{id}` | 204, разом з елементами |
| `POST /canvases/{id}/duplicate` | копія «<назва> (copy)» з усіма елементами. 201 |
| `POST /canvases/{id}/changes` | пакет змін елементів, усе або нічого |

Тіло `changes`: `{"items": {"delete": [...], "create": [...], "update": [...]}}`, виконується в такому порядку: спершу видалення, тож картка, прибрана й повернута в одному пакеті (Undo), лишається на полотні. `create` — нові елементи з `client_id` (UUID від клієнта); поки приймається лише `kind: "task"` (`task_id`, ширина 200–480, висота від 72), інші види дають 422. Елемент із `client_id`, що вже є на полотні, не створюється вдруге: відповідь повертає наявний, тож повтор того самого пакета безпечний; той самий `client_id` для іншої задачі дає 409 `client_id_taken`. `update` — `id` і поля, які змінюються; елемент, якого на полотні вже немає, пропускається і повертається в `skipped`. `delete` — id; відсутній id нічого не робить. Відповідь: `items` (створені й змінені елементи, як збережено), `ids` (`client_id → id`) і `skipped`. Помилка будь-якого елемента (чужа задача — 404, задача вже на цьому полотні — 409 `task_already_on_canvas`, неправильний розмір — 422) лишає полотно без змін.

Ліміти: 100 полотен на користувача (409 `canvas_limit`), 2000 елементів на полотні після пакета (409 `canvas_items_limit`), координати в межах ±1 000 000, `data` елемента до 64 КБ. Пакет блокує рядок полотна, тож пакети одного полотна йдуть по черзі й не перевищать ліміт разом.

**Список полотен** (`/canvas`, пункт Canvas у меню після Projects, `src/features/canvas/`, #216). Сітка карток, останні змінені першими: прев'ю розташування елементів (до 50 прямокутників із `preview`, вписаних у картку з полями; одна картка задачі не заповнює все прев'ю), назва, опис, «24 items · Edited 2 hours ago» (час у часовому поясі з налаштувань). «New canvas» (кнопка вгорі, плитка в кінці сітки або «Create your first canvas» у порожньому стані) відкриває діалог з назвою (обов'язкова, до 100 символів) та описом. Меню картки: Rename (назва й опис, PATCH шле лише змінене), Duplicate (копія «<назва> (copy)» стає першою, фокус на її меню), Delete з підтвердженням, що задачі залишаться. Після кожної дії список оновлюється одразу з відповіді сервера, без очікування перезавантаження. На ліміті 100 полотен діалог чи сповіщення показує повідомлення сервера. Назва картки поки не посилання: маршрут редактора `/canvas/:canvasId` додасть #217.

## Фоновий worker і сповіщення

Сповіщення (таблиця `notifications`) доставляє фоновий worker: Celery з брокером Redis (`app/worker.py`). Логіка в `app/modules/notifications/service.py`, worker лише передає id через брокер.

- **Коли.** Beat раз на хвилину створює нагадування, чий час настав (див. [Нагадування](#нагадування)), раз на 15 с ставить у чергу сповіщення, чий час настав, а задача `deliver` надсилає кожне (`channels.py`): у прив'язаний Telegram, якщо бот налаштований (`TELEGRAM_BOT_TOKEN` і `TELEGRAM_BOT_USERNAME`), інакше лише в лог. Якщо Telegram відв'язали до відправки, сповіщення стає `failed` без повторів.
- **Без дублікатів.** Сповіщення створюють через `service.create_notification` з `dedup_key`, наприклад `task_due:42:1796637600` (задача і її дедлайн в epoch-секундах). Повторне створення з тим самим ключем повертає наявний рядок. Кожна зміна статусу (`pending → queued → sending → sent`) — один UPDATE з умовою на попередній статус, тож дві копії повідомлення брокера чи два worker надішлють сповіщення один раз.
- **Повтори.** Якщо канал кинув `TransientDeliveryError` (лист точно не пішов), сповіщення повертається в `pending` і пробує ще раз через 1, 2, 4, 8 хв. Після 5 спроб воно стає `failed`. Будь-яка інша помилка, зокрема таймаут надсилання (60 с), одразу дає `failed`: лист міг піти, тому не повторюємо.
- **Збої.** Якщо брокер загубив повідомлення, рядок у `queued` через 5 хв ставиться в чергу знову. Якщо worker помер посеред надсилання, рядок у `sending` через 5 хв стає `failed`, а не надсилається вдруге.

Запуск усього стеку (PostgreSQL, Redis, міграції, worker) у Docker:

```bash
docker compose up -d --build
docker compose ps        # worker: healthy
```

Health check worker: `celery inspect ping` через Redis (у `docker-compose.yml`). PostgreSQL з compose слухає `127.0.0.1:5433`, Redis `127.0.0.1:6379` (змінні `COMPOSE_POSTGRES_PORT`, `COMPOSE_REDIS_PORT`). Паролі в compose лише для локальної роботи. Сервіси `api` і frontend є лише в production-конфігурації ([нижче](#production-конфігурація-compose)).

**Образ backend (#232).** Один `Dockerfile` для API, worker, бота й міграцій; сервіси в compose задають свою `command`. Без неї образ запускає API: `uvicorn app.main:app --host 0.0.0.0 --port 8000`, від користувача `taskflow` (uid 1000). Платформу задає не `Dockerfile`, а збірка: для сервера x86 збирай з `--platform linux/amd64` (на Apple Silicon `docker compose up --build` збере arm64). Типово образ працює з `ENV=prod`: без справжніх `SECRET_KEY`, `DOMAIN` і `CREDENTIALS_ENCRYPTION_KEY` контейнер не стартує (#231), а SQL з параметрами в лог не потрапляє. Локальний stack у `docker-compose.yml` задає `ENV=dev`. Health check образу щопівхвилини запитує `GET /health` (лише liveness, не `/health/ready`). У `migrate` і `bot` HTTP-сервера немає, тож там він вимкнений, а worker має свій. Кількість процесів API задає `WEB_CONCURRENCY` (типово 1), адресу reverse proxy, чиїм заголовкам `X-Forwarded-*` довіряти, `FORWARDED_ALLOW_IPS` (типово `127.0.0.1,::1`, для Caddy див. #235). Обидві змінні uvicorn читає сам, як і `UVICORN_TIMEOUT_KEEP_ALIVE`: образ задає 125 с замість типових 5, довше, ніж Caddy тримає вільні з'єднання з API (2 хв), інакше Caddy інколи надсилає запит у щойно закрите з'єднання й відповідає на POST помилкою 502. Caddy в окремому контейнері має іншу адресу: доки її немає в `FORWARDED_ALLOW_IPS`, усі запити приходять з адреси Caddy, і ліміти на IP з #236 стають спільними для всіх. Тому `docker-compose.prod.yml` задає там фіксовану адресу Caddy `10.235.0.2` (#235), а не `*` і не підмережу: з `*` будь-хто, хто дістанеться до порту 8000, підставить `X-Forwarded-For` і обійде ліміти. Перевірити образ локально, без бази (`/health` її не потребує), з `ENV=dev`, щоб не задавати prod-налаштування:

```bash
docker build --platform linux/amd64 -t taskflow-backend .
docker run -d --name tf-api -p 127.0.0.1:8000:8000 -e ENV=dev -e SECRET_KEY=local-check-not-for-production -e DATABASE_URL=postgresql+asyncpg://x:x@127.0.0.1:1/x taskflow-backend
docker inspect tf-api --format '{{.State.Health.Status}}'    # healthy
```

Те саме з prod-налаштуваннями перевіряє CI-job `backend-image`: образ збирається під `linux/amd64`, uvicorn працює від uid 1000, контейнер стає `healthy`, а без prod-налаштувань не стартує.

**Часовий пояс бази (#189).** Сесії застосунку, worker, бота й Alembic працюють в UTC незалежно від `TimeZone` сервера (`app/core/database.py`): SQL, що бере дату чи час без поясу від `timestamptz` (`::date`, `date_trunc`, приведення до `timestamp`), рахує їх в UTC. PostgreSQL з compose запущено з `-c timezone=UTC`, щоб і `psql`, і дампи бачили UTC. Production-конфігурація (`docker-compose.prod.yml`, #234) цей прапорець зберігає: **TimeZone сервера бази в production — `UTC`** (CI-job `prod-compose` це перевіряє). Локальна PostgreSQL може працювати в іншому поясі (на Windows зазвичай `Europe/Kiev`), застосунку це не заважає. Усі колонки з часом мають `DateTime(timezone=True)`, а `tests/test_database_timezone.py` не пропустить колонку без поясу. Старі міграції `c4d8e1f0a9b2` і `a8c2e4f6b0d1` переводять колонки без поясу в `timestamptz` і читають їх у поясі самої бази: `now()` заповнював їх саме в ньому, тож Alembic запам'ятовує цей пояс, перш ніж перемкнути сесію на UTC. SQL-скрипт з `alembic upgrade --sql` з'єднання не має: він виконується в поясі сесії того, хто його запускає, і старі міграції в ньому читають значення саме в цьому поясі, тож запускай його в поясі, в якому працювала база. Базу, що ще нижче `a8c2e4f6b0d1`, спершу мігруй (`alembic upgrade head`), а вже потім запускай новий код і міняй `TimeZone` бази: новий код пише `now()` в UTC, і такі рядки, як і всі старі після зміни поясу, міграція прочитала б не в тому поясі.

Worker поруч з API на хості (та сама база з `.env`), Redis з compose:

```bash
docker compose up -d redis
celery -A app.worker:celery_app worker -B --loglevel=INFO    # Windows: додай --pool=solo
celery -A app.worker:celery_app inspect ping                 # перевірка
```

## Production

Як підняти й обслуговувати сайт на сервері. Тут лише порядок дій; як влаштований кожен сервіс, описано нижче: [Production-конфігурація compose](#production-конфігурація-compose), [Caddy (#235)](#caddy-235), [Бекапи (#238)](#бекапи-238), [Логи](#логи). Сервера ще немає (сервер у [#242](https://github.com/Bohdan778/taskflow/issues/242), перший деплой у [#243](https://github.com/Bohdan778/taskflow/issues/243)), тому адреси тут плейсхолдери: тека `/srv/taskflow` і домен `<IP-через-дефіси>.sslip.io`, наприклад `203-0-113-10.sslip.io` (рішення про sslip.io в [#40](https://github.com/Bohdan778/taskflow/issues/40)).

### Що потрібно на сервері

- Docker Engine 28 або новіший і Docker Compose 2.24.4 або новіший (`docker version`, `docker compose version`).
- Стек публікує назовні лише порти 80 і 443 (TCP, і 443/UDP для HTTP/3), тож firewall відкриває їх і SSH (#242), більше нічого: PostgreSQL і Redis портів хоста не мають, а `api` і `frontend` слухають лише `127.0.0.1`.
- `DOMAIN` вказує на IP сервера (sslip.io робить це сам). Якщо в домену є AAAA-запис, спершу прочитай пункт про IPv6 у [Caddy (#235)](#caddy-235).
- Токен і ім'я офіційного бота з [#175](https://github.com/Bohdan778/taskflow/issues/175): без них стек не стартує.

### Секрети: `.env` на сервері

Усі секрети лежать лише в `/srv/taskflow/.env` поруч із файлами compose: не в Git, не в образах, не в CI. `.env.example` розрахований на локальну розробку, тож для сервера простіше написати `.env` з нуля. Ключі генеруй на самому сервері (`openssl` є в Ubuntu):

```bash
git clone https://github.com/Bohdan778/taskflow.git /srv/taskflow
cd /srv/taskflow
# umask лише в дужках: інакше й файли з наступного git pull стануть 600,
# і образи, що працюють не від root, не прочитають код
( umask 077; cat > .env ) <<ENV
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
DOMAIN=203-0-113-10.sslip.io
SECRET_KEY=$(openssl rand -hex 32)
CREDENTIALS_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr '+/' '-_')
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TELEGRAM_BOT_TOKEN=<токен від @BotFather>
TELEGRAM_BOT_USERNAME=<ім'я бота без @>
ENV
docker compose config --quiet    # нічого не друкує, якщо всі обов'язкові змінні на місці
```

Рядки з `<…>` заміни справжніми значеннями до запуску: `config --quiet` перевіряє лише, що змінна не порожня, тож плейсхолдер пройде, а бот потім перезапускатиметься без кінця.

З `COMPOSE_FILE` у `.env` усі команди `docker compose` у цій теці працюють з prod-стеком без `-f`; команди нижче на це розраховують. Ключ з `openssl rand -base64 32 | tr '+/' '-_'` — звичайний ключ Fernet (32 байти в base64url), такий самий, як з команди в `.env.example`.

Що зміна секрету робить з уже робочим сайтом:

- **`SECRET_KEY`** підписує токени входу: після зміни всі користувачі виходять з акаунта й входять знову.
- **`CREDENTIALS_ENCRYPTION_KEY`** шифрує токени Google у базі: з іншим ключем їх не прочитати, і кожен користувач під'єднує Google Calendar знову. Тримай копію ключа поза сервером і окремо від бекапів (наприклад, у менеджері паролів).
- **`POSTGRES_PASSWORD`** PostgreSQL бере лише при створенні тому бази. Щоб змінити його потім, спершу зміни пароль у самій базі (`docker compose exec postgres psql -U taskflow -d taskflow -c "ALTER USER taskflow PASSWORD '<новий>'"`), потім у `.env`, потім `docker compose up -d`: він перестворить контейнери з новим паролем, і postgres теж.
- **`DOMAIN`** потрапляє в бандл frontend під час збірки: після зміни перезбирай (`docker compose up -d --build`). З Google Calendar онови ще адресу повернення в Google Cloud (`https://<новий DOMAIN>/settings/google-calendar/callback`, [Google Calendar](#google-calendar)). Ім'я sslip.io міняється разом з IP сервера, тож новий сервер означає новий `DOMAIN` (#40).

### Змінні

Контейнери бачать лише змінні з `x-prod-env` у `docker-compose.prod.yml` і ті, що compose підставляє в окремі сервіси; решта налаштувань з `.env.example` (ліміти запитів, `LOG_LEVEL`, строк дії токена тощо) лишаються типовими. Щоб змінити якесь у production, додай його в `x-prod-env`. `ENV=prod`, `DATABASE_URL` і `REDIS_URL` compose задає сам, у `.env` їх не пиши.

| Змінна | Обов'язкова | Що задає |
|---|---|---|
| `DOMAIN` | так | ім'я сайту без `https://`; з нього беруться сертифікат Caddy, адреса API в бандлі, `CORS_ORIGINS` і адреса повернення Google |
| `SECRET_KEY` | так | підпис токенів входу, щонайменше 32 символи (#231) |
| `CREDENTIALS_ENCRYPTION_KEY` | так | ключ Fernet для токенів Google у базі |
| `POSTGRES_PASSWORD` | так | пароль бази без спецсимволів (він стоїть в URL бази) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | так | офіційний бот (#175); нагадування від worker теж ідуть через нього |
| `COMPOSE_FILE` | ні | `docker-compose.yml:docker-compose.prod.yml`, щоб не писати `-f` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | ні | [Google Calendar](#google-calendar); порожні — без Google |
| `CORS_ORIGINS` | ні | порожня — лише `https://$DOMAIN` |
| `TELEGRAM_FORCE_IPV4` | ні | `true`, якщо бот не дістається до Telegram (#163) |
| `WEB_CONCURRENCY` | ні | кількість процесів API, типово 1 |
| `CADDY_CERT_ISSUER` | ні | `acme` (Let's Encrypt, типово) або `internal` для перевірки на машині, куди домен не вказує |
| `BACKUP_DIR`, `BACKUP_KEEP_DAYS`, `BACKUP_KEEP_MIN` | ні | тека дампів (типово `./backups`), скільки днів їх тримати (14) і скільки найновіших лишати за будь-якого віку (7) |
| `PROD_API_PORT`, `PROD_FRONTEND_PORT` | ні | порти `api` і `frontend` на `127.0.0.1` для перевірок на самій машині (8000 і 8080) |

### Перший запуск

```bash
cd /srv/taskflow    # клон і .env з кроку вище
docker compose up -d --build
docker compose ps -a                               # усе healthy, bot: Up, migrate: Exited (0)
# /health/ready дає 503, поки API стартує і worker ще не записав heartbeat
# (до 30 с після старту): повтори за пів хвилини
curl -fsS http://127.0.0.1:8000/health/ready       # {"status":"ok",...}
curl -fsSI https://203-0-113-10.sslip.io/          # 200 і заголовки безпеки
```

Перший `up` збирає образи на сервері, створює порожню базу, застосовує всі міграції (`migrate`) і лише потім запускає `api`, `worker` і `bot`. Сертифікат від Let's Encrypt Caddy отримує за перші хвилини; поки його немає, `https://` не відкривається (перевірка на справжньому домені в [#244](https://github.com/Bohdan778/taskflow/issues/244)). Якщо production має стартувати не з порожньої бази, а з наявної, спершу пройди перевірку даних з [#40](https://github.com/Bohdan778/taskflow/issues/40) і прочитай абзац «Часовий пояс бази (#189)» у [Фоновий worker і сповіщення](#фоновий-worker-і-сповіщення).

### Оновлення

```bash
cd /srv/taskflow
docker compose run --rm backup     # дамп перед оновленням
git rev-parse --short HEAD         # запиши: сюди повертатись при відкаті
git pull
docker compose up -d --build
docker compose ps -a
```

`up -d --build` перезбирає образи й перестворює лише ті контейнери, що змінились; `migrate` застосовує нові міграції раніше, ніж стартують `api`, `worker` і `bot`. Поки перезапускаються `api` і `frontend`, сайт кілька секунд недоступний. Зміну `caddy/Caddyfile` `up` не підхоплює (змонтовано теку, контейнер не міняється), її перечитує `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`.

**Відкат.** Повертайся до коміту, який `git rev-parse` показав перед `git pull`. Чи принесло оновлення міграції, покаже `git diff --stat <коміт> HEAD -- migrations/`.

- **Без міграцій:** `git checkout <коміт>`, потім `docker compose up -d --build`.
- **З міграціями** старий `migrate` не знає нової ревізії в базі й завершується з помилкою, тож `api`, `worker` і `bot` не стартують. Тоді спершу відновлюй дамп, зроблений перед оновленням: `docker compose stop api worker bot`, `docker compose run --rm backup sh /scripts/restore.sh <дамп перед оновленням>`, далі `git checkout <коміт>` і `docker compose up -d --build`. Усе, що користувачі записали після того дампу, при цьому пропадає.

Після `git checkout <коміт>` Git не на гілці, і `git pull` там не працює: перед наступним оновленням спершу `git checkout main`. Автодеплой з образів GHCR після CI буде в [#246](https://github.com/Bohdan778/taskflow/issues/246); до того сервер збирає образи з коду сам.

### Логи на сервері

```bash
docker compose logs -f --tail=100 api           # стежити за API
docker compose logs --since 1h worker bot       # worker і бот за останню годину
docker compose logs api | grep 'REQUEST_ID'     # усе про один запит
docker compose logs caddy                       # сертифікати, помилки проксі
```

API, worker і бот пишуть JSON, по рядку на подію, з маскованими паролями й токенами ([Логи](#логи)). `REQUEST_ID` — значення заголовка `X-Request-ID` з відповіді API: за ним знаходяться всі рядки того запиту. Лог контейнера Docker видаляє разом з контейнером, тож після `up -d --build` логи старої версії зникають: якщо вони можуть знадобитися, перед оновленням збережи їх (`docker compose logs > logs-before-update.txt`). Docker тримає щонайбільше 5 файлів по 10 МБ на контейнер і старіші рядки видаляє сам; довше зберігати логи можна лише вивозячи їх із сервера (поки не налаштовано).

### Часовий пояс бази: `TimeZone = UTC`

PostgreSQL у prod-стеку запущено з `-c timezone=UTC`, і CI-job `prod-compose` це перевіряє. Застосунок, worker, бот і Alembic однаково працюють в UTC, тож час у базі не залежить від поясу сервера, а дамп правильно відновлюється й на сервері з іншим `TimeZone`. Перевірити на сервері:

```bash
docker compose exec postgres psql -U taskflow -d taskflow -c 'SHOW TimeZone'    # UTC
```

Чому це важливо і що робити з базою, яку мігрували в іншому поясі: абзац «Часовий пояс бази (#189)» у [Фоновий worker і сповіщення](#фоновий-worker-і-сповіщення).

### Бекап і відновлення

```bash
docker compose run --rm backup     # дамп у ./backups, старі прибираються
docker compose run --rm backup ls -l /backups    # імена дампів (тека належить root)

docker compose stop api worker bot
docker compose run --rm backup sh /scripts/restore.sh taskflow-20261217T030000Z.dump
docker compose up -d
```

У дампі вся база разом із вкладеннями, але не `.env`: щоб відновити сайт на новому сервері, потрібні дамп, той самий `CREDENTIALS_ENCRYPTION_KEY` і решта `.env`. Відновлення не видаляє поточну базу: вона лишається як `taskflow_before_restore_<час UTC>`, а скрипт наприкінці друкує, як її прибрати. Подробиці в [Бекапи (#238)](#бекапи-238). Розклад бекапів, копія поза сервером і тест відновлення на сервері будуть у [#245](https://github.com/Bohdan778/taskflow/issues/245); до того бекап роблять вручну.

### Що ще не зроблено

Хост і деплой ідуть в Етапі 6 [PLAN.md](PLAN.md): сервер і firewall ([#242](https://github.com/Bohdan778/taskflow/issues/242)), перший деплой ([#243](https://github.com/Bohdan778/taskflow/issues/243)), HTTPS на справжньому домені ([#244](https://github.com/Bohdan778/taskflow/issues/244)), розклад і копія бекапів ([#245](https://github.com/Bohdan778/taskflow/issues/245)), автодеплой ([#246](https://github.com/Bohdan778/taskflow/issues/246)) і фінальна перевірка ([#247](https://github.com/Bohdan778/taskflow/issues/247)), а перед ними security review коду ([#241](https://github.com/Bohdan778/taskflow/issues/241)).

## Production-конфігурація compose

`docker-compose.yml` лишається dev-стеком, а `docker-compose.prod.yml` (#234) його доповнює (override) до повного сайту: PostgreSQL, Redis, `migrate`, `api`, `frontend`, `worker`, `bot` і Caddy перед ними (#235).

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps -a    # усе healthy, bot: Up, migrate: Exited (0)
```

Щоб не писати `-f` щоразу, на сервері можна задати `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml` (так робить CI). Потрібен Docker Compose 2.24.4 або новіший (`!reset` і `!override` у файлі) і Docker Engine 28 або новіший: старіші версії пускали до портів, опублікованих на `127.0.0.1`, інші машини з тієї самої локальної мережі (врахувати в #242).

- **Секрети лише з `.env`** поруч із файлами compose, не з Git. Обов'язкові: `DOMAIN`, `SECRET_KEY`, `CREDENTIALS_ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`; без будь-якої з них compose не стартує й називає її. Необов'язкові: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `CORS_ORIGINS`, `TELEGRAM_FORCE_IPV4`, `WEB_CONCURRENCY`, `CADDY_CERT_ISSUER`, `BACKUP_DIR`, `BACKUP_KEEP_DAYS`, `BACKUP_KEEP_MIN` (див. нижче). У контейнери потрапляють лише змінні з `x-prod-env` у `docker-compose.prod.yml`, а решта налаштувань з `.env.example` лишаються типовими: щоб змінити якесь у production, додай його туди. Оточення з dev-файлу prod-файл замінює цілком (`!override`), тож dev-налаштування в production не потрапить; CI це перевіряє. `DATABASE_URL`, `REDIS_URL` і `ENV=prod` compose задає сам. `POSTGRES_PASSWORD` стоїть в URL бази, тож генеруй його без спецсимволів: `python -c "import secrets; print(secrets.token_hex(32))"`. PostgreSQL бере пароль лише при створенні тому: зміна `POSTGRES_PASSWORD` потім потребує `ALTER USER` у базі.
- **Окремий проєкт `taskflow-prod`**: контейнери й том бази не перетинаються з dev-стеком на тому самому комп'ютері.
- **PostgreSQL і Redis без `ports`**: доступні лише всередині мережі compose. PostgreSQL з `-c timezone=UTC` (див. вище).
- **`migrate`** виконується один раз (`restart: "no"`); `api`, `worker` і `bot` чекають на його успіх. Решта сервісів `restart: unless-stopped`.
- **`api`** і **`frontend`** слухають лише `127.0.0.1:8000` і `127.0.0.1:8080` (`PROD_API_PORT`, `PROD_FRONTEND_PORT`), для перевірок на самій машині. Назовні сайт відкриває Caddy (#235, нижче), що ходить до них мережею `edge`. Запити на ці порти з самої машини приходять до API з адреси шлюзу мережі compose (на кшталт `172.18.0.1`), а не з `127.0.0.1`, тож ліміти з #236 у них спільні, а `X-Forwarded-For` з них API не довіряє.
- **`frontend`** збирається з `VITE_API_URL=https://$DOMAIN` (адреса потрапляє в бандл, #233): після зміни `DOMAIN` перезбирай з `--build`. Тому в браузері сайт працює лише через Caddy на `https://$DOMAIN`. `frontend` під'єднаний лише до мережі `edge`: до PostgreSQL і Redis він не дістає.
- **`bot`** стартує разом з рештою, без профілю `telegram`, один процес (другий на тій самій базі зупиняється на старті, #175). Без токена він виходив би й перезапускався без кінця, тому `TELEGRAM_*` тут обов'язкові.
- **Health checks**: `api` і `frontend` беруть їх з образів, `worker` — `celery inspect ping`, PostgreSQL і Redis — свої; у `migrate` і `bot` HTTP-сервера немає, тож перевірка образу на `/health` там вимкнена (`healthcheck: disable: true`), інакше вони ставали б `unhealthy`.
- **Логи** контейнерів обмежені: щонайбільше 5 файлів по 10 МБ на контейнер (`docker compose logs`).

### Caddy (#235)

Сервіс `caddy` (образ `caddy:2.11-alpine`, конфіг `caddy/Caddyfile`) єдиний слухає порти хоста 80 і 443 (443/udp для HTTP/3). Домен береться лише з `DOMAIN` у `.env`.

- **HTTPS**: сертифікат для `DOMAIN` від Let's Encrypt (справжній перевіряємо в #244), `http://` переадресовується на `https://` (308). Сертифікати й ACME-акаунт лежать у томі `caddy-data`: без нього Caddy випускає їх наново, а Let's Encrypt дає лише кілька сертифікатів на домен за тиждень, тож том не видаляй.
- **Маршрути**: `/api/*`, `/health` і `/health/*` на `api:8000`, решта на `frontend:8080`. Тому `/health/ready` видно й ззовні (#244).
- **Заголовки безпеки** на кожній відповіді, і на власних помилках Caddy (413, 502) теж (`handle_errors`): `Strict-Transport-Security` (рік, без `includeSubDomains`), `Content-Security-Policy` (скрипти, стилі, шрифти й запити лише з самого сайту, без inline-скриптів; лише там, де сервіс не надіслав власної, тож завантаження вкладення лишається з `sandbox` від API, #241), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`; заголовка `Server` немає. Через CSP тема до першого малювання ставиться не inline-скриптом, а файлом `frontend/public/theme-init.js`. Новий зовнішній ресурс (шрифт з CDN, аналітика, віджет) потребує правки CSP у `caddy/Caddyfile`, інакше браузер його заблокує (видно в консолі).
- **Ліміти тіла запиту** (#253): 1 MiB на будь-який запит, 11 MiB на завантаження вкладення (`POST /api/v1/tasks/{id}/attachments`; файл понад 10 МБ API відхиляє сам, з власним повідомленням). Більше Caddy відповідає 413 без тіла. Ще Caddy чекає заголовки запиту щонайбільше 10 с, а все тіло 10 хв (файл на 10 МБ проходить і на каналі ~140 кбіт/с).
- **Адреса клієнта**: Caddy замінює `X-Forwarded-For` клієнта адресою, яку бачить сам, а `api` довіряє цьому заголовку лише від Caddy (`FORWARDED_ALLOW_IPS=10.235.0.2`). Для цього Caddy, `api` і `frontend` мають окрему мережу `edge` з фіксованою підмережею `10.235.0.0/24`, де лише Caddy має адресу `10.235.0.2`, а решта контейнерів отримує адреси з `10.235.0.128/25`. Якщо підмережа перетинається з мережею сервера, зміни разом `subnet`, `gateway`, `ip_range`, `ipv4_address` Caddy і `FORWARDED_ALLOW_IPS` у `docker-compose.prod.yml`. Між Caddy і API з'єднання тримаються 2 хв, а uvicorn їх 125 с (`UVICORN_TIMEOUT_KEEP_ALIVE`, #232), тож 502 через щойно закрите з'єднання не буде.
- **IPv6**: мережа `edge` лише IPv4. Якщо сервер має IPv6, а в домену є AAAA-запис, Docker передає IPv6-з'єднання до Caddy через свій проксі, і API бачить кожного такого клієнта як `10.235.0.1`: усі IPv6-користувачі ділять один ліміт (#236). Тож до першого деплою (#243) або не публікуй AAAA-запис, або ввімкни IPv6 у мережі `edge` (`enable_ipv6`, своя ULA-підмережа, статична IPv6-адреса Caddy, додана до `FORWARDED_ALLOW_IPS`). Тут це не перевірено: Docker на машині розробки був без IPv6.

**Локальна перевірка без домену.** Let's Encrypt не видасть сертифікат для домену, що не вказує на твою машину, тому для перевірки додай до `.env.prod` `CADDY_CERT_ISSUER=internal`: Caddy підпише сертифікат власним локальним CA. `DOMAIN` лишається публічним іменем (наприклад `taskflow.example.com`, #231), а запити до нього спрямовуй на свою машину:

```bash
docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml cp caddy:/data/caddy/pki/authorities/local/root.crt caddy-root.crt
curl --resolve taskflow.example.com:443:127.0.0.1 --cacert caddy-root.crt -I https://taskflow.example.com/
```

У браузері: додай `127.0.0.1 taskflow.example.com` у `hosts` (`/etc/hosts`, на Windows `C:\Windows\System32\drivers\etc\hosts`) і відкрий `https://taskflow.example.com`. Браузер попередить про невідомий CA: або імпортуй `caddy-root.crt` як довірений, або прийми попередження. HSTS запам'ятає `https://` для цього імені на рік, тож після перевірки прибери рядок з `hosts`. `caddy-root.crt` у `.gitignore`. Те саме, але без браузера, перевіряє CI-job `prod-compose`.

Порти 80 і 443 на машині мають бути вільні. Перечитати змінений `caddy/Caddyfile` (і після `git pull`) без перезапуску: `docker compose ... exec caddy caddy reload --config /etc/caddy/Caddyfile`. У контейнер змонтовано теку `caddy/`, а не сам файл: змонтований файл після `git pull` лишився б старим, і `reload` мовчки перечитав би його.

Локальна перевірка, не чіпаючи dev-`.env`: поклади prod-значення в `.env.prod` (він теж у `.gitignore`) і додай `--env-file .env.prod` до кожної команди. `DOMAIN` має бути публічним іменем, не `localhost` (#231), наприклад `taskflow.example.com`. Те саме перевіряє CI-job `prod-compose`: стек стає healthy, PostgreSQL і Redis не слухають жодного порту хоста, база в UTC, через API працюють реєстрація, вхід і створення задачі, `/health/ready` відповідає `ok`, а бандл frontend звертається до `https://DOMAIN`. Бот у CI не запускається (токен там несправжній), його налаштування перевіряються в конфігу.

### Бекапи (#238)

Сервіс `backup` у `docker-compose.prod.yml` робить `pg_dump` бази в теку `./backups` на хості й прибирає старі дампи (`scripts/backup/backup.sh`). З `up` він не стартує, лише на вимогу:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm backup
# backup: /backups/taskflow-20261217T030000Z.dump (52K)
```

- **Що в дампі**: уся база, разом із вкладеннями задач (вони лежать у ній). Формат `pg_dump --format=custom`: стиснутий, читається `pg_restore`. Ім'я з часом UTC, файл доступний лише власнику (`600`). Сайт під час бекапу працює: `pg_dump` бере один узгоджений знімок. Redis не бекапимо: там лише черга задач worker і лічильники лімітів.
- **Чого в дампі немає**: `.env`. Зберігай `CREDENTIALS_ENCRYPTION_KEY` окремо від дампів: без того самого ключа токени Google з відновленої бази не прочитати, і користувачам доведеться під'єднати Google знову.
- **Строк зберігання**: дампи, старші за `BACKUP_KEEP_DAYS` днів (типово 14), видаляються після кожного нового бекапу, але найновіші `BACKUP_KEEP_MIN` (типово 7) лишаються за будь-якого віку: якщо бекапи тижнями не робилися, наступний запуск не видалить останні вдалі. Обидві змінні й `BACKUP_DIR` (типово `./backups`) задаються в `.env`. Дамп спершу пишеться в тимчасовий файл і стає `taskflow-*.dump`, лише коли `pg_restore --list` його прочитав.
- **Образ**: той самий `postgres:16`, що й у бази, тож `pg_dump` не старший за сервер. Міняючи версію PostgreSQL, міняй обидва (CI це перевіряє).
- **Власник файлів**: теку `./backups` створює Docker, і вона, як і дампи в ній, належить root (дампи з правами `600`). Читати чи копіювати їх (#245) треба від root або через контейнер.
- **Розклад і копія поза сервером** будуть у #245. Наприклад, щодня о 03:00 через cron root на сервері (`sudo crontab -e`), з логом поза текою дампів: `0 3 * * * cd /srv/taskflow && docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm backup >> /var/log/taskflow-backup.log 2>&1`.

**Відновлення** (`scripts/backup/restore.sh`). Спершу зупини все, що пише в базу: поки до неї є інші з'єднання, скрипт відмовляється.

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml stop api worker bot
docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm backup \
  sh /scripts/restore.sh taskflow-20261217T030000Z.dump
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

Дамп відновлюється в нову базу `taskflow_restore` однією транзакцією, і лише коли він увесь там, бази міняються іменами. Поточна база не видаляється, а лишається як `taskflow_before_restore_<час UTC>`: невдале відновлення нічого не змінює, а після вдалого перевір сайт і видали стару базу командою, яку скрипт друкує наприкінці. Дамп з іншого сервера теж підходить: об'єкти стають власністю користувача `taskflow` (`--no-owner`).

**Інший TimeZone.** Усі стовпці часу в базі `timestamptz`, а дамп пише їх зі зсувом, тож на сервері з іншим `TimeZone` моменти лишаються тими самими. Це перевіряє `scripts/backup/check.sh` (у CI в job `prod-compose`): робить бекап, перевіряє ротацію на старих файлах, відновлює дамп у PostgreSQL з `timezone=Europe/Kyiv`, перевіряє, що `restore.sh` відмовляється при відкритому з'єднанні, і порівнює кожну таблицю з оригіналом, а `created_at`, `due_at` і `start_time` ще й як моменти. Ще він падає, якщо в базі з'явиться стовпець `timestamp without time zone`. Локально, з піднятим prod-стеком (порівнянню потрібна база, в яку ніхто не пише, тож worker і бота зупиняємо):

```bash
docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.prod.yml stop worker bot
COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml COMPOSE_ENV_FILES=.env.prod sh scripts/backup/check.sh
```

Скрипт працює з тимчасовою текою й окремим контейнером `tf-restore-check`, тож базу стеку й `./backups` лише читає. Для перевірки потрібні в базі задача з `due_at` і подія розкладу.

## Health checks

Два ендпоінти без авторизації, у корені застосунку, не під `/api/v1` (#229). У відповіді лише статус і назви перевірок: без версій, адрес і тексту помилок.

- **`GET /health`.** Процес API живий: `200 {"status": "ok"}`. Нічого більше не перевіряє, тож саме його бере health check контейнера API (#232, #234): збій бази чи worker не має прибирати API з роботи.
- **`GET /health/ready`.** Чи можна користуватися базою, Redis і фоновим worker: `200`, якщо всі три в порядку, інакше `503`. Тіло однакове: `{"status": "ok" | "fail", "checks": {"database": …, "redis": …, "worker": …}}`, кожна перевірка `"ok"` або `"fail"`. Для моніторингу, не для health check контейнера.
  - база: `SELECT 1`; Redis: `PING`; worker: є ключ heartbeat у Redis;
  - перевірки йдуть одночасно, на кожну щонайбільше 2 с (`CHECK_TIMEOUT`), тож залежність, що прийняла з'єднання й мовчить, не підвісить запит. Виняток: скасований запит до бази SQLAlchemy закриває через asyncpg, а той чекає на закриття ще до 2 с, тож проти бази, що тримає з'єднання і мовчить, відповідь (однаково `503`) може зайняти до 4 с. Таймаут монітора варто ставити від 5 с;
  - невдала перевірка пише в лог `readiness check <назва> failed: <клас помилки>`, без тексту помилки (там може бути URL з паролем).
- **Heartbeat worker.** Beat-задача `worker.heartbeat` раз на 30 с записує в Redis ключ `taskflow:worker:heartbeat`, що живе 90 с. Задача йде через чергу, як і решта, тож ключ є, лише поки worker бере задачі. Після зупинки worker `/health/ready` покаже `worker: "fail"` щонайпізніше за 90 с; після старту `ok` з'явиться з першим heartbeat (до 30 с). `fail` означає «жоден worker не взяв heartbeat з черги за 90 с», а не лише «процес зупинено»: heartbeat, що простояв у черзі понад 30 с, скасовується (`expires`), тож довго забита черга (наприклад, довга синхронізація календаря на всіх процесах) теж дасть `fail`, хоча worker працює. Тоді й нагадування запізнюються, тож сигнал корисний; процес перевіряє `celery inspect ping` (health check контейнера worker).
- **Логи.** Запити до `/health` і `/health/ready` (з query string чи без) не пишуться в access-лог uvicorn (`app/modules/health/logging.py`).

Логіка в `app/modules/health/service.py`, ендпоінти в `router.py`. Тести (`tests/test_health.py`) підміняють Redis на fakeredis.

## Telegram-бот

Бот (aiogram, `app/bot.py`) — окремий процес, який сам питає Telegram про нові повідомлення (long polling), тож публічна адреса йому не потрібна. Він уміє прив'язати акаунт (#30) і виконувати команди (#31); нагадування (#32) надсилає worker, див. [Нагадування](#нагадування).

1. У Telegram напиши [@BotFather](https://t.me/BotFather) `/newbot` і отримай токен.
2. У `.env`: `TELEGRAM_BOT_TOKEN=<токен>` і `TELEGRAM_BOT_USERNAME=<ім'я бота без @>`.
3. Запусти бота поруч з API (та сама база з `.env`):

   ```bash
   python -m app.bot
   ```

   Або в Docker: `docker compose --profile telegram up -d` (змінні `TELEGRAM_BOT_TOKEN` і `TELEGRAM_BOT_USERNAME` з оточення). На один токен має працювати один процес бота: Telegram віддає кожне повідомлення лише одному, тож другий процес мовчки забирав би частину повідомлень. Тому другий процес на тій самій базі одразу зупиняється з повідомленням `A bot process for @<бот> is already running on this database` (advisory-блокування в Postgres, #175). Процес на іншій базі цього не бачить, тому кожне середовище має свого бота (див. нижче).

   Опис бота (текст у порожньому чаті до **Start** і в профілі) бот сам задає при старті з `DESCRIPTION` і `SHORT_DESCRIPTION` у `app/modules/telegram/bot.py`; так само меню команд. Код задає їх без мови, тож змінювати їх у BotFather марно: наступний старт поверне текст з коду. Описів і команд для окремих мов у BotFather не задавай: їх код не перезаписує, і користувачі з такою мовою бачили б їх замість тексту з коду.

   Якщо бот не може підключитися (`Cannot connect to host api.telegram.org:443`), бо системний резолвер дає `127.0.0.2` замість адреси Telegram (бувало на Windows без IPv6), додай у `.env` `TELEGRAM_FORCE_IPV4=true`, див. [Типові проблеми](#типові-проблеми).

### Офіційний бот і тестовий

Бойовий бот TaskFlow і бот для розробки — два різні боти з різними токенами (#175). Один токен на двох базах розділив би повідомлення: `/start` з посиланням із бойового сайту міг би потрапити в базу розробника, і прив'язка не спрацювала б.

1. **Створення** (у [@BotFather](https://t.me/BotFather), один раз для кожного бота):
   - `/newbot`: назва (бойовий `TaskFlow`, тестовий, наприклад, `TaskFlow Dev`) і username, що закінчується на `bot`;
   - `/setuserpic`: аватар;
   - `/setjoingroups` → `Disable`: бот працює лише в приватних чатах, у групах йому нічого робити.

   Опис і меню команд у BotFather не задавай: їх задає код (див. вище).
2. **Токен** — це пароль бота. Він лежить лише в `.env` того середовища, де працюють API, worker і бот (compose бере змінні з `.env` поруч з `docker-compose.yml`), а не в Git, чатах чи скриншотах. Якщо токен засвітився, у BotFather `/revoke` видає новий, а старий перестає працювати.
3. **Постійна робота:** бот, API і worker мають працювати з однією базою: посилання з **Connect Telegram** API записує в свою базу, а бот шукає його у своїй. Тому:
   - поки API на хості з `DATABASE_URL` на `localhost:5432`, бот теж запускай на хості, `python -m app.bot`;
   - профіль `telegram` у compose бере базу compose (на хості це `localhost:5433`): вмикай його, лише коли API і worker теж працюють з нею.

   Обидва способи одразу не запускай: на різних базах вони не бачать блокування один одного і ділять повідомлення. `docker compose --profile telegram up -d` піднімає бота з `restart: unless-stopped`, тож після збою чи перезапуску Docker він стартує знову. Якщо обірвалося з'єднання з базою, яке тримає блокування (наприклад, перезапустили Postgres), бот сам зупиняється, а перезапуск бере блокування знову. Поки все працює на комп'ютері розробника, бот відповідає, лише коли той увімкнений, а сайт на `localhost` доступний тільки з нього. Для інших людей потрібен сервер (#40, #41, #44).
4. **Перевірка від початку до кінця:** на сайті **Settings → Telegram → Connect Telegram**, посилання відкриває бота з описом з коду, **Start** прив'язує акаунт (картка показує `Connected as @<твій username>`, а без username просто `Connected`), а `/today` у боті показує задачі цього акаунта.

**Прив'язка.** У застосунку **Settings → Telegram → Connect Telegram** дає одноразове посилання `t.me/<бот>?start=<токен>` на 10 хвилин (`TELEGRAM_LINK_TOKEN_TTL_MINUTES`, 1–1440). Відповідь містить `expires_at` і `expires_in` (секунди): картка рахує строк від моменту відповіді, тож годинник комп'ютера, що відстає чи поспішає, на нього не впливає. Telegram відкриває бота, кнопка **Start** надсилає `/start <токен>`, і бот прив'язує цей Telegram до акаунта. Токен спрацьовує один раз; нове посилання скасовує попереднє; у базі лише SHA-256 токена. Якщо цей Telegram уже прив'язаний до іншого акаунта, прив'язка переходить на новий. `/start` у групі бот ігнорує. API: `GET /api/v1/telegram` (статус і чи налаштований бот), `POST /api/v1/telegram/link-token` (503 без бота), `DELETE /api/v1/telegram` (відв'язати; заодно скасовує незавершене посилання). «Log out of all devices» і зміна пароля теж відв'язують Telegram і скасовують незавершене посилання (#313): чат, прив'язаний із викраденим токеном, інакше лишився б.

**Команди.** Працюють лише в приватному чаті і лише з прив'язаним Telegram (інакше бот просить прив'язати акаунт у Settings). Дні й час показані в часовому поясі з Settings. Відповіді англійською, з HTML-форматуванням (#200): задачі згруповані (`🔴 Overdue`, `📅 Today`, `🗓 Later`, `📌 No date`), назва жирним з пріоритетом, другим рядком курсивом проєкт, дедлайн і `#id`. Назви задач, подій і проєктів показуються як написані: `<` чи `&` у назві не ламають повідомлення. Довгі списки в `/today` і `/schedule` закінчуються рядком `…and N more in TaskFlow.`; якщо щось пішло не так, бот відповідає `Something went wrong. Try again in a minute.`

- `/today`: відкриті задачі (todo, in progress), які треба зробити сьогодні (за часом), потім прострочені (найстаріші першими), до 20, і сьогоднішні події.
- `/tasks`: відкриті задачі по групах Overdue → Today → Later → No date, у групі за пріоритетом (`P1` найважливіший), по 8 на сторінку; група йде підряд через сторінки, тож прострочені завжди на початку першої (#271); під списком кнопки `‹ 1/3 ›` гортають сторінки в тому самому повідомленні.
- `/add <назва> [!1-!5] [дата] [час]`: нова задача.
- `/done <id>` (або `/done #id`): позначити задачу виконаною.
- `/schedule`: події на найближчі 7 днів, згруповані за днями.
- `/habits`: звички на сьогодні (#201), див. нижче.
- `/help`: список команд.

Під списками `/today` і `/tasks` бот показує кнопки з назвою задачі (`✓ Write report`, до 24 символів, по 2 в ряд): натискання робить те саме, що `/done id`, підтвердження спливає вгорі чату (`✅ Done: …`), а список оновлюється на місці, на тій самій сторінці (або попередній, якщо остання сторінка спорожніла). Кнопки `✓ #id` під списками, надісланими до #200, працюють як раніше: результат приходить новим повідомленням.

`/add`: після назви можна додати в будь-якому порядку (по одному кожного виду) пріоритет `!1`–`!5` (1 найвищий, за замовчуванням 3), дату (`today`, `tomorrow`, `сьогодні`, `завтра`, `DD.MM`, `DD.MM.YYYY`, `YYYY-MM-DD`) і час `HH:MM`. Дата без часу означає 23:59, час без дати означає сьогодні, `DD.MM`, що вже минуло цього року, означає наступний рік. Токени читаються з кінця: якщо токен того ж виду трапився вдруге, він і все перед ним лишаються в назві (`/add Звіт !1 !2` дає назву `Звіт !1` і пріоритет 2). Кінцевий токен, схожий на дату чи час, але некоректний (`31.02`, `25:00`), дає помилку, а не стає частиною назви; так само `!0` і `!6` дають помилку про пріоритет.

**Швидке додавання (#203).** Будь-яке повідомлення, що не є командою, бот пропонує як задачу: звичайний текст, переслане повідомлення чи підпис до фото. Бот відповідає на нього чернеткою (`📝 New task?`: назва, пріоритет, дедлайн) з кнопками **✅ Create** і **Cancel**, і нічого не створює до **Create**.
- **Як читається текст.** Перший рядок читається як `/add`: пріоритет, дата й час у кінці. Решта рядків стає описом. Перший рядок довший за 200 символів обрізається, а повний текст іде в опис. Рядок лише з датою (`tomorrow 18:00`) стає назвою без дедлайну.
- **Невірна дата.** У власному тексті невірна дата (`31.02`) дає ту саму помилку, що й `/add`. У пересланому рядок стає назвою як є: чужий текст не виправиш.
- **Після Create.** Задача створюється, чернетка змінюється на `✅ Created: …`, а на вихідне повідомлення ставиться реакція 👍 (✅ боти ставити не можуть: його немає серед стандартних реакцій Telegram). **Cancel** змінює чернетку на `Cancelled.`.
- **Повторне натискання.** Чернетка зберігається в таблиці `telegram_task_drafts` і зникає після Create чи Cancel. Повторне чи одночасне натискання, а також натискання під чернеткою, старшою за 7 днів, відповідає `Draft not found…` і задачі не створює.
- **Що ігнорується.** Невідомі команди, стікери й голосові отримують `I don't know that command`, а повідомлення в групах бот ігнорує.

**Звички (`/habits`, #201).**
- **Список.** Звички зі списку (не з архіву) на сьогодні, у порядку з сайту: `✅` чи `⬜`, для кількісних звичок `3/8`, для «N разів на тиждень» `2/3 this week`, поточний стрік (`🔥 5 days`, `🔥 1 week`). Звички, яких сьогодні немає в розкладі, йдуть одним рядком `Not today: …`, без кнопок.
- **Відмітка в один дотик.** Під списком кнопка на кожну звичку (до 40). Дотик ставить відмітку, повторний знімає її. У кількісної звички дотик додає `+1`, поки не досягнуто мети, а на меті знімає одну відмітку. Список оновлюється на місці.
- **Ті самі відмітки, що на сайті.** Відмітка з бота видна на вкладці Today, і навпаки.
- **День відмітки.** Кнопка відмічає день повідомлення, під яким вона: натискання після півночі під учорашнім списком чи підсумком відмічає вчорашній день.
- **Тиждень.** Кнопка `📅 Week` показує останні 7 днів кожної звички: `✅` виконано, `⬜` пропущено, `▫️` не за розкладом; `← Today` повертає список.
- **Звичку видалили чи архівували на сайті** до натискання: бот пояснює це спливним повідомленням і оновлює список.

```text
/add Купити хліб
/add Звіт !1 завтра 18:00
/add Оплатити інтернет 10.12
```

### Нагадування

Нагадування в Telegram (#32) створює worker (`app/modules/reminders/service.py`, beat раз на хвилину), тож потрібні запущений worker з `-B`, прив'язаний Telegram і змінні `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` у самого worker (у compose він бере їх з оточення, як і бот). Без бота чи без прив'язки нагадування не створюються. Час у тексті показано в поясі з Settings. Текст у HTML, як і відповіді на команди (`⏰ <b>Write report</b>` і другим рядком `Due at 18:00 · #12`); payload зберігає `parse_mode`, тож нагадування, збережене до #200 без нього, надсилається простим текстом.

Під нагадуванням є кнопки (#202). Під нагадуванням про дедлайн це `✓ Done`, `⏰ 15 min`, `⏰ 1 h`, під нагадуванням про подію `⏰ 5 min`, `⏰ 15 min`, `⏰ 1 h`. 5 хвилин є лише для подій, бо нагадування про подію типово приходить за 15 хвилин.
- **Кнопки будуються під час відправки.** Кнопку відкладання, після якої нагадування прийшло б у момент дедлайну чи початку або пізніше, бот не показує.
- **`✓ Done`** закриває задачу, як `/done`, а нагадування змінюється на результат.
- **Відкладання** зберігає те саме нагадування ще раз на «зараз + N хвилин». Воно знову приходить з кнопками і так само не надсилається після дедлайну чи початку.
- **Повторне натискання.** Під одним повідомленням відкласти можна один раз: повторне натискання показує вже вибраний час і нічого не додає.
- **Якщо до натискання задачу закрили чи видалили, дедлайн чи подію перенесли або відкладати вже пізно,** бот пояснює це спливним повідомленням і в самому нагадуванні, без помилки. Нове нагадування за новим часом прийде саме.

- **Дедлайн задачі:** за `task_due_lead_minutes` (60) до `due_at`, для задач у todo чи in progress.
- **Початок події:** за `event_start_lead_minutes` (15) до `start_time`.
- **Ранковий план:** о `work_day_start` у робочі дні (`work_days`), той самий список, що й `/today`, на день плану, навіть якщо план прийшов уже після опівночі. Унизу звички на цей день, ще не відмічені (`🔁 Habits`), без кнопок.
- **Вечірній підсумок:** о `work_day_end` у робочі дні: що виконано за день, що лишилося відкритим (з простроченим), скільки подій завтра. Кінець о 00:00 означає опівніч після робочого дня, і підсумок буде про цей день. Якщо підсумок надіслано вже наступного дня (кінець о 00:00 або запізнілий підсумок), події наступного дня в ньому підписано «Today», бо той день уже настав. Якщо якісь звички за день не відмічені, підсумок перелічує їх (`🔁 Habits not marked (N)`), а під ним по кнопці на кожну: дотик відмічає звичку за підсумований день і змінює лише свою кнопку, текст лишається.
- **Нагадування про звички (#201):** о `habit_reminder_time` (типово 20:00) щодня, не лише в робочі дні, список звичок на сьогодні, ще не відмічених, з такими самими кнопками, як у підсумку. Якщо невідмічених немає, нагадування не приходить. Вмикається і вимикається (`remind_habits`) разом з часом у Settings → Reminders. Як і план, приходить щонайбільше на годину пізніше.

Нагадування, пропущене, поки worker не працював, приходить один раз до дедлайну чи початку події, а після них уже ні. Ранковий план і вечірній підсумок приходять щонайбільше на годину пізніше, інакше не приходять; ця година діє і через північ (план о 23:30 ще прийде о 00:10). Якщо Telegram недоступний або відповів 429, спроба повторюється через 1, 2, 4, 8 хв (після 429 не раніше, ніж через вказаний Telegram `retry_after`). Нагадування про дедлайн чи подію, повтор якого припав уже після дедлайну чи початку, не надсилається, а позначається як failed з `expired` у `last_error`. Ранковий план і вечірній підсумок повтори не обрізають: годинний ліміт діє лише на їх створення, а запізнілий план усе ще корисний. Кожне нагадування надсилається один раз, і повторний запуск його не дублює. Якщо дедлайн перенести, прийде нове нагадування, а якщо змінити лише «за скільки хвилин», то ні.

Керування: `PATCH /api/v1/users/me/settings` з полями `remind_task_due`, `task_due_lead_minutes` (1–1440), `remind_event_start`, `event_start_lead_minutes` (1–1440), `morning_plan`, `evening_summary`, `remind_habits`, `habit_reminder_time` (`HH:MM`, місцевий час). У вебзастосунку це картка **Settings → Reminders**: п'ять перемикачів, «за скільки хвилин» для задач і подій і час нагадування про звички. Поки Telegram не прив'язаний, вона неактивна з поясненням.

## Google Calendar

Користувач підключає свій Google-акаунт у **Settings → Google Calendar** (#38), і worker копіює його події розкладу в основний календар цього акаунта (#39, див. [Синхронізація](#синхронізація-з-google-calendar)). Без налаштувань нижче все інше працює як звичайно, а картка каже, що Google Calendar на цьому сервері не налаштований.

**Налаштування** (один раз для сервера):

1. У [Google Cloud Console](https://console.cloud.google.com/) створи проєкт і ввімкни **Google Calendar API**.
2. Налаштуй екран згоди OAuth (**Google Auth Platform**): тип **External**, дозволи `openid`, `email` і `https://www.googleapis.com/auth/calendar.events.owned` (події лише у власних календарях користувача). Поки застосунок у стані **Testing**, додай себе в **Test users**: інших акаунтів Google не пустить.
3. Створи **OAuth client ID** типу **Web application**. В **Authorized redirect URIs** додай точно `http://localhost:5173/settings/google-calendar/callback`: це сторінка frontend, а не API.
4. У `.env`:

   ```bash
   GOOGLE_CLIENT_ID=<Client ID>
   GOOGLE_CLIENT_SECRET=<Client secret>
   CREDENTIALS_ENCRYPTION_KEY=<ключ>   # python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   ```

   Якщо задано `GOOGLE_CLIENT_ID` або `GOOGLE_CLIENT_SECRET`, потрібні всі три: інакше застосунок не стартує і називає відсутні. Сам `CREDENTIALS_ENCRYPTION_KEY` можна задати й без Google. Інша адреса frontend: `GOOGLE_REDIRECT_URI`, та сама, що в Google Cloud.

У стані **Testing** Google робить refresh token недійсним через 7 днів, тож акаунт доведеться підключати знову. Для постійної роботи застосунок треба опублікувати (**In production**). Доки Google його не перевірив (verification), користувачі бачать попередження про неперевірений застосунок, і підключитися можуть [не більш як 100 нових](https://support.google.com/cloud/answer/7454865); для себе цього досить.

**Як це працює.** `POST /api/v1/integrations/google-calendar/authorize` дає адресу сторінки згоди Google (authorization code flow з PKCE). Google повертає браузер на сторінку frontend, а та передає `code` і `state` в `POST .../callback` разом з токеном самого користувача. `state` зашифрований, діє 10 хвилин і називає того, хто почав: завершити підключення може лише він, тому чуже посилання на Google нічого не підключить. Якщо на сторінці згоди зняти галочку календаря, нічого не підключається. `GET /api/v1/integrations/google-calendar` показує стан, `DELETE` відключає: токен видаляється з бази одразу, а потім TaskFlow відкликає свій доступ у Google. Google відкликає доступ до акаунта цілком, тому, поки той самий акаунт підключений в іншого користувача TaskFlow, доступ лишається. Якщо підключити інший Google-акаунт поверх наявного, доступ до попереднього так само відкликається. Якщо Google у цю мить недоступний, у лозі буде `not revoked`, і доступ можна забрати вручну на [myaccount.google.com/connections](https://myaccount.google.com/connections).

**Зберігання.** Таблиця `integrations`: по одному рядку на користувача і сервіс, зі станом (`connected` або `reconnect_required`) і даними синхронізації (`last_synced_at`, `last_error`, див. нижче). Зберігається лише refresh token, зашифрований ключем `CREDENTIALS_ENCRYPTION_KEY` (Fernet), якого в базі немає. Ключ не губи і не міняй без потреби: з іншим ключем збережені токени не прочитати, і користувачам доведеться підключитися знову.

### Синхронізація з Google Calendar

Одностороння (#39): TaskFlow → Google. Тому «Log out of all devices» і зміна пароля від'єднують Google Calendar і відкликають доступ у Google (#313): з викраденим токеном можна було б підключити свій Google-акаунт і отримувати чужий розклад. Нова подія, її зміна чи видалення в TaskFlow за пів хвилини-хвилину з'являються в основному календарі (`primary`) підключеного акаунта. Те, що змінили в самому Google Calendar, назад не приходить, а наступна зміна події в TaskFlow перезапише копію в Google. Потрібен запущений worker з `-B` (див. [Фоновий worker](#фоновий-worker-і-сповіщення)) і налаштований Google у його `.env`.

- **Що копіюється.** Назва, опис, початок і кінець. Після підключення копіюються події, які ще не закінчились; минулі — лише якщо їх змінити. Після відключення копії в Google лишаються. Якщо підключити той самий акаунт знову, наявні копії оновлюються, а не дублюються.
- **Як це влаштовано** (`app/modules/integrations/sync.py`). Кожен запис події додає рядок у `calendar_sync_jobs` у тій самій транзакції, лише якщо користувач підключив Google. Запит до розкладу ніколи не чекає Google, і збій Google не зачіпає події TaskFlow. Beat-задача `calendar.sync` раз на 30 с бере готові завдання пачками по 50, до 4 пачок за раз, оновлює access token (він не зберігається) і записує подію в Google. Id події в Google вибирає TaskFlow і зберігає в `schedule_events.external_event_id` ще до запиту, тож повтор після загубленої відповіді оновлює ту саму подію, а не створює другу. Подію, видалену в самому Google, наступна зміна створює знову під новим id. Зміна події під час синхронізації не губиться: вона піде наступним проходом.
- **Помилки.** Тимчасові (Google чи мережа сервера недоступні, 5xx, 429, ліміти запитів, вимкнений у Google Cloud Calendar API) повторюються через 1, 2, 4 … хв, далі щогодини, скільки знадобиться: довгий збій не губить жодної зміни. Запит, який Google відхиляє (інші 4xx), не повторюється: завдання знімається, а подія піде знову при наступній зміні. Остання помилка видна в `last_error` (`GET /api/v1/integrations/google-calendar`) і як попередження в картці Settings. Вона зникає після вдалого проходу, коли жодна подія вже не чекає на повтор. Якщо Google більше не приймає refresh token (доступ забрали в акаунті, сплив тиждень у режимі **Testing**, знято дозвіл на календар або змінено `CREDENTIALS_ENCRYPTION_KEY`), стан стає `reconnect_required`, завдання чекають, а після **Reconnect** у Settings усе надсилається знову.
- **Кілька worker.** Узяте завдання інші worker не беруть 10 хв, тож кілька worker з `-B` подію не дублюють.

## Логи

API, worker і бот пишуть лог однаково, у stderr (#230, `app/core/log_config.py`):

- **Формат.** `LOG_FORMAT=json` — один JSON-об'єкт на рядок: `time` (UTC), `level`, `logger`, `message`, `request_id`, `user_id`, далі `exception` з трасуванням, якщо є, і поля з `extra=`. `text` — читабельні рядки для розробки. Типово `auto`: JSON при `ENV=prod`, текст в інших випадках. Рівень — `LOG_LEVEL` (типово `INFO`) для всіх логерів, зокрема uvicorn; worker бере його замість `--loglevel`. `uvicorn --no-access-log` і далі вимикає access-лог.
- **Request id.** Кожен HTTP-запит має id: з заголовка `X-Request-ID`, якщо той схожий на id (до 128 символів `A-Za-z0-9._:-`; так його може передати проксі), інакше новий. Він повертається у відповіді в `X-Request-ID` і стоїть на кожному рядку цього запиту, зокрема в access-лозі uvicorn і в рядку про необроблену помилку, тож скаргу користувача можна знайти в лозі. `user_id` з'являється, коли запит пройшов авторизацію. У worker `request_id` — id задачі Celery.
- **Секрети.** Обидва формати маскують перед записом (`[REDACTED]`): значення `password`, `token`, `secret`, `api_key`, `authorization` та подібних у тексті, полях `extra` і query string, `code`/`state` OAuth в адресах, `Bearer …`, JWT, токени Telegram-бота, хеші Argon2 і `[parameters: …]` у помилках SQLAlchemy. Це страховка: у лог однаково пишемо id, а не тіла запитів.

## Типові проблеми

| Помилка | Причина і рішення |
|---|---|
| `Invalid configuration. Fix your .env` | Немає `.env`, відсутня/некоректна змінна (див. перелік у повідомленні) або команду запущено не з кореня проєкту |
| `password authentication failed` | Невірний пароль у `DATABASE_URL` |
| `database "taskflow" does not exist` | Не виконано крок 4 |
| `connection refused` на порту 5432 | PostgreSQL не запущений (на Windows: служба `postgresql-x64-NN`) |
| `Could not connect to the message broker` (`Error 10061 connecting to localhost:6379`) у celery | Redis не запущений: `docker compose up -d redis` |
| `ModuleNotFoundError` | Не активовано venv або не виконано `pip install -r requirements.txt` |
| `alembic: command not found` | venv не активовано |
| `alembic upgrade head`: `Cannot limit descriptions to 5000 characters: rows with a longer description (tasks: N, …)` | У базі є описи, довші за 5000 символів. Міграція їх не обрізає (це текст користувача) і зупиняється, нічого не змінивши. Скороти ці описи (`SELECT id FROM tasks WHERE char_length(description) > 5000`, так само для `habits`, `schedule_events`, `projects`) і запусти міграцію знову |
| `alembic upgrade head`: `Cannot make emails unique whatever their case: email addresses shared by more than one account: N` | До #251 email порівнювався з урахуванням регістру, і `Bob@…` та `bob@…` могли стати двома акаунтами. Міграція їх не зливає й не видаляє (це окремі акаунти зі своїми даними) і зупиняється, нічого не змінивши. Знайди їх (`SELECT id, email, created_at FROM users WHERE lower(email) IN (SELECT lower(email) FROM users GROUP BY lower(email) HAVING count(*) > 1) ORDER BY lower(email), id`), лиши по одному акаунту на адресу і запусти міграцію знову. Обережно: `DELETE FROM users` каскадом видаляє задачі, звички, проєкти й події цього користувача |
| `python -m app.bot`: `Cannot connect to host api.telegram.org:443 … refused` | На деяких Windows системний резолвер дає `127.0.0.2` замість адреси Telegram (перевірка: `python -c "import socket; print(socket.getaddrinfo('api.telegram.org', 443))"`). Додай у `.env` `TELEGRAM_FORCE_IPV4=true`: бот питатиме лише IPv4-адресу (#163) |

## Frontend

SPA у `frontend/`: React + Vite + TypeScript, Tailwind CSS + shadcn/ui, React Router, TanStack Query. Потрібен **Node.js 24+**.

```bash
cd frontend
npm install
cp .env.example .env      # PowerShell: Copy-Item .env.example .env
npm run dev               # http://localhost:5173
```

`VITE_API_URL` у `frontend/.env`: адреса backend без `/api/v1` (локально `http://localhost:8000`). Порт 5173 уже дозволено в `CORS_ORIGINS` backend. Без цієї змінної, або якщо це не http(s)-адреса чи вона закінчується на `/api/v1`, `npm run build` падає, а dev-сервер показує сторінку з помилкою конфігурації.

| Скрипт | Що робить |
|---|---|
| `npm run dev` | dev-сервер Vite |
| `npm run build` | перевірка типів і production-збірка в `dist/` |
| `npm run check:chunks` | після `build`: падає, якщо JS-чанк у `dist/assets` більший за 500 kB (так само в CI). Кожна сторінка — окремий чанк (`lazy` у `src/app/routes.tsx`) |
| `npm run lint` | ESLint |
| `npm run format` / `format:check` | Prettier (з сортуванням Tailwind-класів) |
| `npm run typecheck` | TypeScript без збірки |
| `npm test` | Vitest + Testing Library |
| `npm run gen:api` | типи API з `openapi.json` у `src/lib/api/schema.d.ts` |

### Production-образ frontend

`frontend/Dockerfile` (#233) збирає застосунок (`npm ci`, `npm run build`) і віддає `dist/` через nginx на порту 8080 від користувача `nginx` (uid 101), без root. Будь-який шлях, що не є файлом (`/tasks/1` тощо), отримує `index.html`, тож після перезавантаження чи за посиланням відкривається застосунок. `index.html` і `theme-init.js` (#235) не кешуються, а файли з `/assets/` (з хешем у назві) кешуються на рік; відсутній файл з `/assets/` дає 404, а не `index.html`. Конфіг: `frontend/nginx/nginx.conf`. Порт 80, який `docker ps` теж показує, лишився від базового образу nginx (`EXPOSE` не скасувати): там нічого не слухає, публікуйте лише 8080, без `docker run -P`. HTTPS, заголовки безпеки й маршрут `/api` на backend дає Caddy перед ним ([Caddy (#235)](#caddy-235)).

Адреса API потрапляє в бандл під час збірки, тому її задає аргумент `VITE_API_URL` (як у `frontend/.env`: без `/api/v1`); без нього збірка падає. Файли `.env` в образ не потрапляють (`frontend/.dockerignore`). Перевірити локально:

```bash
docker build --platform linux/amd64 --build-arg VITE_API_URL=http://localhost:8000 -t taskflow-frontend frontend
docker run -d --name tf-web -p 127.0.0.1:8080:8080 taskflow-frontend
docker inspect tf-web --format '{{.State.Health.Status}}'    # healthy
sh frontend/scripts/check-image.sh http://127.0.0.1:8080     # те саме перевіряє CI
```

Стадія збірки йде на платформі машини (її результат лише статичні файли), а образ nginx під `linux/amd64`, тож на ARM-ноутбуці збирається без емуляції Node.

### Перевірка в браузері (Claude Code)

Скіл `playwright-cli` (`.claude/skills/playwright-cli/`, від Microsoft, Apache-2.0) дає Claude Code відкрити запущений `npm run dev` у браузері: пройти маршрути, клікнути, прочитати консоль, перемкнути тему і зробити скриншот. Скіл викликає команду `playwright-cli`, її треба встановити один раз:

```bash
npm install -g @playwright/cli@latest
playwright-cli --version
```

Окремий браузер не потрібен: з `--browser=chrome` використовується встановлений Chrome.

### Типи API

Типи генеруються з OpenAPI backend, тому запити перевіряються компілятором:

```ts
import { api } from "@/lib/api"

const { data } = await api.GET("/api/v1/tasks/{task_id}", {
  params: { path: { task_id: 1 } },
})
```

Помилкова відповідь (не 2xx) кидає `ApiError` з полями `status`, `code`, `message`, `details` (формат помилок backend). Якщо backend недоступний (немає мережі, CORS), клієнт кидає `NetworkError`. Обидва класи імпортуються з `@/lib/api`. TanStack Query повторює запит до трьох разів при `NetworkError`, 5xx, 408 і 429. Інші 4xx і помилки в коді запиту не повторюються. Заголовок `Retry-After` поки не враховується.

Після зміни API на backend онови схему і типи (з кореня репозиторію, з активованим venv):

```bash
python -m scripts.export_openapi frontend/openapi.json
cd frontend && npm run gen:api
```

Сервер і база для цього не потрібні, але потрібні змінні з `.env` backend. Закоміть `openapi.json` і `schema.d.ts` разом. CI перевіряє, що `frontend/openapi.json` збігається з API: якщо змінюєш контракт backend, онови схему в тому ж PR.

### Layout і стани екранів

Сторінки після входу показуються в `ProtectedLayout` (`src/app/`). Sidebar містить розділи з ТЗ 8.2. На ширині від 768 px його можна згорнути до іконок кнопкою в topbar або Ctrl/Cmd+B, і стан зберігається в `localStorage`. На вужчому екрані розділи відкриваються шторкою з кнопки в topbar. Унизу sidebar є меню акаунта: email, тема (Light/Dark/System) і вихід. Сторінка сама рендерить свій `<main>` з `<h1>`, а layout його не додає. Якщо сторінка падає, помилка показується всередині layout, і навігація лишається.

Стани завантаження, порожнечі й помилки (Додаток B ТЗ) беріть зі спільних компонентів, а не верстайте вручну:

| Компонент | Коли |
|---|---|
| `QueryState` (`@/components/query-state`) | результат `useQuery`: завантаження, помилка з «Try again», порожньо або дані. Якщо фоновий refetch не вдався, дані лишаються на екрані. Вимкнений запит (`enabled: false`) без даних нічого не рендерить |
| `LoadingState` (`@/components/states`) | завантаження: спінер з підписом або власний `Skeleton` сторінки (`children`) |
| `EmptyState` | даних ще немає: що сталося і наступна дія (`children`, наприклад кнопка «New task») |
| `ErrorState` | помилка: текст з `ApiError`/`NetworkError` (помилки в коді користувач не бачить), «Try again» через `onRetry` |

```tsx
const tasks = useQuery(...)
return (
  <QueryState
    query={tasks}
    errorTitle="Could not load tasks"
    isEmpty={(list) => list.length === 0}
    empty={<EmptyState title="No tasks yet" description="Create the first one." />}
  >
    {(list) => <TaskList tasks={list} />}
  </QueryState>
)
```

Заголовок стану за замовчуванням `h2`. Якщо стан займає всю сторінку, передайте `level={1}`.

### Dashboard

`/` (`src/features/dashboard/`) — стартова сторінка з одного запиту `GET /dashboard`. Блоки: **Daily progress** («2 of 3 done» зі смугою), **Quick add** (назва і Due: No date, Today або Tomorrow — дедлайн 23:59 того дня за місцевим часом, як у бота), **AI Assistant** (заглушка до Phase 5 з посиланням на `/assistant`), **Today** (задачі на сьогодні і прострочені; дата простроченої з іншого року — з роком), **Today's schedule** (події дня; якщо початок або кінець припадає на інший день, біля часу є дата; «Open calendar» відкриває день у календарі), **Upcoming** (дедлайни й події наступних 7 днів по днях) і **Board** (кількість у колонках і перші картки). Задача відкривається в панелі над дошкою (`/tasks/:id`). Запит лежить під ключем `["tasks", "dashboard"]`, тож будь-який запис задачі (швидке створення, переміщення на дошці, збереження в деталях) його перезавантажує.

### Завдання: Kanban і список

`/tasks` (`src/features/tasks/`) показує завдання дошкою з колонками To do / In progress / Done або таблицею (`?view=list`). Архівні завдання дошка не показує, вони у вкладці **Archive** (`?view=archive`, `GET /tasks?status=archived&sort=-updated_at`); повернути завдання з архіву можна полем Status у його картці. Фільтри теж живуть в URL: `?project=<id>` або `?project=none` (без проєкту), `?priority=1,2`, `?due=overdue` (кнопка **Overdue**: відкриті задачі з `due_at` до початку сьогодні в часовому поясі з налаштувань, як `overdue` на dashboard; сюди веде «N more overdue»; поки фільтр увімкнений, **Add task** сховано, бо нова задача без дедлайну одразу зникла б). Пріоритет показується як P1…P5, де P1 найвищий.

- **Порядок.** Дошка завантажує всі завдання трьох статусів одним запитом (`GET /tasks?status=…&sort=position`), а фільтри застосовуються на сторінці. Переміщення шле `PATCH /tasks/reorder` з `after_id` картки над місцем вставки. Сервер ставить завдання одразу під неї, тому порядок той самий і з увімкненим фільтром, і після перезавантаження.
- **Optimistic update.** Картка переїжджає одразу. Якщо сервер відмовив, вона повертається на місце, а над дошкою з'являється помилка з назвою завдання. Коли не лишається переміщень у польоті, дошка перезавантажується, щоб узяти позиції від сервера.
- **Перетягування** (dnd-kit): миша тягне всю картку (клік лишається кліком), палець після довгого натискання, клавіатура через ручку картки (Space, стрілки, Space або Escape). Для тих, хто не може перетягувати (WCAG 2.5.7), меню картки має Move up / Move down / Move to <колонка>.
- **Автоархів.** Beat-задача `tasks.archive` раз на 5 хв архівує завдання, виконані в попередні дні, і відкриті завдання, чий день дедлайну вже минув, у часовому поясі з налаштувань (`archive_user_tasks` у `app/modules/tasks/service.py`). Тобто виконане сьогодні лишається в Done до півночі, а прострочене видно як Overdue до кінця дня дедлайну. Завдання, яке сьогодні змінили (наприклад, повернули з архіву), чекає до наступної півночі. Аналітика рахує архівоване після виконання як виконане.
- **Швидке створення** («Add task» унизу To do): Enter створює завдання і лишає поле відкритим для наступного. На відфільтрованій дошці нове завдання отримує обраний проєкт і пріоритет, який фільтр показує.
- **Файли.** У деталях завдання є розділ Files: до завдання можна прикріпити до 20 файлів по 10 МБ (PDF, Word/Excel/PowerPoint у форматах docx/xlsx/pptx, OpenDocument, RTF, TXT/CSV/MD, PNG/JPEG/GIF/WebP). Усі файли одного користувача разом займають не більше 500 МБ (`ATTACHMENTS_MAX_BYTES_PER_USER`, інакше `409`), а завантажень на користувача не більше 100 на годину (`RATE_LIMIT_UPLOAD_PER_USER`, #241). Сервер (`app/modules/tasks/files.py`) перевіряє не лише розширення, а й вміст файлу за сигнатурою, відмовляє офісним файлам з макросами (`vbaProject.bin` у docx/xlsx/pptx; модулі LibreOffice Basic і скрипти в теках `Basic/` чи `Scripts/` в odt/ods/odp, також у вбудованих об'єктах, #332). Також відмовляє RTF із вбудованими чи пов'язаними OLE-об'єктами (керувальні слова `\object`, `\objdata` тощо, #333; картинки `\pict` проходять), RTF, що запускає програму чи відкриває інший файл: поле, чий тип не зі списку звичайних (`_RTF_FIELD_TYPES`: PAGE, HYPERLINK, TOC, REF, MERGEFIELD тощо; DDE, INCLUDEPICTURE, LINK, DATABASE і подібні не проходять), шаблон `\template`, джерело злиття `\mailmerge`, піддокумент `\subdocument`, пов'язана картинка фігури `pibName`. Поле, яке не прочитати однозначно, теж не проходить: поле в полі (наприклад IF з MERGEFIELD), `\bin` чи `\u` з `\uc` не 1 в інструкції. А ще docx/xlsx/pptx і odt/ods/odp з OLE-об'єктом чи ActiveX усередині (за байтами, не за назвою), з вкладеним файлом з макросами, з altChunk, з пов'язаним OLE-об'єктом, шаблоном, піддокументом чи фреймом на іншому комп'ютері (`TargetMode="External"` у `.rels`), docx із полем, чий тип не зі списку звичайних (DDE, INCLUDEPICTURE тощо; цитати Zotero/Mendeley, IF з MERGEFIELD і `= { NUMPAGES } - 1` проходять), з джерелом даних злиття чи пов'язаною картинкою, odt/ods з DDE-зв'язком, з розділом, таблицею, діапазоном клітинок, об'єктом, фреймом чи картинкою з іншого файлу, xlsx/ods із посиланням на іншу книгу, DDE чи WEBSERVICE/RTD/IMAGE у формулі, xlsx із зовнішніми посиланнями чи підключеннями до даних (перевіряються всі XML-частини файлу, і перехідний, і strict OOXML; понад 32 МБ XML на файл сервер не читає і просить зберегти як PDF), а також zip з двома записами однієї назви чи понад 10 000 записів. Звичайні поля, гіперпосилання й діаграми з даними в xlsx проходять, а діаграма, чиї дані пов'язані із зовнішньою книгою Excel, ні: у `.rels` це той самий зв'язок, що й пов'язаний OLE-об'єкт. Сервер також чистить назву. Старі doc/xls/ppt не приймаються зовсім (#262): макроси в них (VBA, макроаркуші Excel 4.0, проєкт PowerPoint усередині документа) сигнатурою не перевірити, тож сервер просить перезберегти файл у docx/xlsx/pptx. Уже прикріплені раніше такі файли лишаються й завантажуються як і досі. Файли зберігаються в Postgres (`task_attachments`) і видаляються разом із завданням. API: `GET/POST /tasks/{id}/attachments` (тіло запиту це сам файл, назва в `?filename=`), `GET …/{attachment_id}/download`, `DELETE …/{attachment_id}`. Завантаження віддається з `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` і `Content-Security-Policy: default-src 'none'; sandbox`, тож браузер не відкриває файл як сторінку.
- **Деталі поза `/tasks`** (#214). Вікно деталей (`TaskDetailsSheet`) відкривається над будь-якою сторінкою за адресою `<page>/tasks/:taskId`, як Canvas відкриватиме `/canvas/:canvasId/tasks/:taskId`; сторінка Tasks лишає свою `/tasks/:taskId`. Сторінка передає свій шлях у проп `page` (у `TaskDetailsSheet` і `TaskLink`, адреса з `taskDetailsPath` у `task-details-route.ts`). Закриття повертає на цю сторінку з її `search`: назад в історії, якщо деталі відкрито посиланням зі сторінки, інакше заміною адреси. Фокус повертається на елемент з `data-task-link` і id задачі (його ставить `TaskLink`, інший елемент сторінки може поставити сам), а якщо його немає, на `#main-content`. Незбережені зміни захищені на будь-якій такій адресі. Щоб фокус повертався, маршрут сторінки і її маршрут `tasks/:taskId` мають спільний `handle.page` (`RouteHandle`, як `page: "tasks"` у `/tasks/:taskId?`) або це один маршрут із `tasks/:taskId?`, інакше `FocusMainOnNavigate` переводить фокус на сторінку при кожному відкритті й закритті. На сторінці, що не знайшла задачу, кнопка зветься Back (на Tasks лишається Back to tasks).

### Проєкти

`/projects` (`src/features/projects/`) показує проєкти картками: спершу активні, нижче розділ Archived. На картці кількість завдань у кожній колонці, пораховані з уже завантаженої дошки, без окремих запитів. «New project» і меню картки (Edit, Archive або Restore, Delete) працюють і зі списку, і зі сторінки проєкту `/projects/:projectId`. На сторінці проєкту його завдання показані таблицею, а «Open on board» відкриває дошку з фільтром `?project=<id>`.

- **Колір.** Один із восьми іменованих кольорів палітри (`colors.ts`) або без кольору. Колір, заданий через API поза палітрою, показується як Custom і зберігається, доки його не змінять: редагування шле лише змінені поля.
- **Видалення.** Спершу підтвердження. Завдання проєкту лишаються, але без проєкту (`project_id = NULL` на сервері), і дошка перезавантажується. Зі сторінки проєкту після видалення відкривається список (історія заміняється, тож Back не веде на видалений проєкт).
- **Не знайдено.** Id, що не може бути проєктом (`/projects/abc`), і 404 від сервера показують «Project not found» з посиланням назад. Неправильний id на сервер не запитується.

### Структура

```
frontend/src/
  app/          # провайдери, маршрути (routes.tsx: маршрути з ТЗ 8.2), layout і навігація
  components/   # спільні компоненти (стани екранів у states.tsx); ui/ належить shadcn (npx shadcn@latest add ...)
  features/     # екрани за модулями: tasks/, projects/, dashboard/ ...
  lib/          # API-клієнт, QueryClient, env, утиліти
```

## Тести

Інтеграційні тести працюють на реальній PostgreSQL в окремій базі `<ім'я з DATABASE_URL>_test` (наприклад `taskflow_test`). Її створювати вручну не треба: при першому запуску вона створюється, до неї застосовуються міграції, перед кожним тестом таблиці очищуються. Dev-база не чіпається. Роль у `DATABASE_URL` має мати право `CREATEDB`.

```bash
pip install -r requirements-dev.txt
pytest
```

Інша тестова база: `TEST_DATABASE_URL=postgresql+asyncpg://... pytest` (ім'я бази має закінчуватись на `_test`, інакше тести не запустяться). Фікстури: `client`, `user`, `auth_headers`, `other_user`, `other_auth_headers` (див. `tests/conftest.py`).

Швидше під час роботи:

```bash
pytest -m "not migrations"   # без тестів міграцій: вони займають більше половини часу
pytest tests/test_tasks.py   # один файл
pytest --lf                  # лише тести, що впали минулого разу
```

Тести міграцій (`tests/test_migrations.py`, маркер `migrations`) запускайте, коли змінюєте `migrations/` або моделі; CI запускає їх завжди. Новий маркер спершу додайте в `markers` у `pytest.ini`: незареєстрований `@pytest.mark.<назва>` (зокрема з одруківкою) зупиняє прогін (`--strict-markers`).

## CI

GitHub Actions (`.github/workflows/ci.yml`) запускається на кожен PR і push у `main`:

- **lint-and-types**: `ruff check .` і `mypy` (конфіги: `ruff.toml`, `mypy.ini`), а також відповідність `frontend/openapi.json` до API;
- **tests**: `pytest` проти сервісу PostgreSQL 16 (`DATABASE_URL` і `SECRET_KEY` задаються в workflow);
- **frontend**: ESLint, Prettier, відповідність `schema.d.ts` до `openapi.json`, TypeScript, Vitest, збірка;
- **frontend-image**: збірка `frontend/Dockerfile` під `linux/amd64`, контейнер стає healthy, працює не від root і віддає застосунок, зокрема глибокі маршрути (`frontend/scripts/check-image.sh`).
- **prod-compose**: `docker-compose.prod.yml` повністю: стек healthy, PostgreSQL і Redis без портів хоста, база в UTC; через Caddy з локальним CA: редирект на HTTPS, заголовки безпеки, реєстрація, вхід і задача, ліміти тіла запиту, а API бачить адресу клієнта й не вірить підробленому `X-Forwarded-For` ([Production-конфігурація compose](#production-конфігурація-compose)).

Окремий workflow **Windows** (`.github/workflows/windows.yml`) на `windows-latest` запускає лише `frontend/vitest.drive-letter.test.ts`: тест, що Vitest, запущений з теки з малою літерою диска (`c:\…`), завантажує себе один раз (#104). На Ubuntu цей тест пропускається. Workflow запускається не на кожен PR, а лише коли змінено те, від чого тест залежить: файли в корені `frontend/` (зокрема `package-lock.json` і `vite.config.ts`, але не `Dockerfile` і `.dockerignore`), `frontend/src/test/`, `frontend/src/lib/env*` або сам workflow. Крім того, щопонеділка о 06:00 UTC він запускається на `main`: так видно поломки, що приходять ззовні репозиторію (нова версія Node 24.x чи образу `windows-latest`). Про невдалий запуск за розкладом GitHub повідомляє того, хто останнім змінював рядок `cron`. Версія Node у `windows.yml`, `ci.yml` (job `frontend` і список образів у `frontend-image`) і `frontend/Dockerfile` (`node:24-alpine`) однакова: змінюйте її всюди. Вручну для будь-якої гілки, що містить цей workflow: `gh workflow run windows.yml --ref <гілка>`. Не робіть його обов'язковою перевіркою (required check) у захисті гілки: на PR без цих змін він не запускається, і обов'язкова перевірка чекала б на нього вічно.

Локально те саме:

```bash
pip install -r requirements-dev.txt
ruff check .          # автовиправлення: ruff check . --fix
mypy
pytest
```

PR варто зливати лише коли всі jobs зелені.

## Структура проєкту

```
app/
  main.py          # створення FastAPI-застосунку, підключення роутерів
  core/            # спільне ядро, яке імпортують усі модулі
    config.py      # типізовані налаштування (pydantic-settings)
    database.py    # engine, сесія, Base, INT_MAX, ID_MAX
    security.py    # Argon2, створення і перевірка JWT
    encryption.py  # шифрування збережених токенів інтеграцій
    dependencies.py  # FastAPI-залежності (get_current_user)
    errors.py      # єдиний формат помилок і обробники винятків
  modules/         # по модулю на частину API (#13)
    <name>/        # router.py (HTTP), service.py (логіка і SQL), schemas.py, models.py
                   # auth (реєстрація, логін), users (/users/me, налаштування), tasks, projects,
                   # schedule, habits, analytics, integrations (Google Calendar)
  models/          # реєстр усіх моделей для Alembic
  schemas/         # спільні Pydantic-типи (common.py)
tests/             # pytest: інтеграційні тести API
migrations/        # міграції Alembic
frontend/          # React SPA (див. розділ Frontend)
scripts/           # службові скрипти (export_openapi.py)
alembic.ini
requirements.txt
PLAN.md            # план робіт
```

Правило: роутери відповідають за HTTP, бізнес-логіка живе в `service.py` модуля, моделі SQLAlchemy не повертаємо напряму у відповідях API (тільки Pydantic-схеми).

## Робота з міграціями

Зміни схеми БД виконуються тільки через Alembic, не вручну в БД.

```bash
# створити міграцію після зміни моделей
alembic revision --autogenerate -m "короткий опис"

# застосувати
alembic upgrade head

# відкотити на один крок
alembic downgrade -1
```

Обов'язково перечитай згенерований файл у `migrations/versions/` перед комітом. Якщо додаєш NOT NULL поле до таблиці, де вже є дані, роби в три кроки: nullable → заповнення (backfill) → NOT NULL.

## Як долучитися до розробки

1. Відкрий [Issues](https://github.com/Bohdan778/taskflow/issues) і обери задачу (спершу з міткою `phase-1-backend`). Порядок і залежності описані в [PLAN.md](PLAN.md).
2. Напиши коментар у issue, що береш її, щоб двоє не робили одне й те саме.
3. Створи гілку від актуального `main`:
   ```bash
   git checkout main
   git pull
   git checkout -b feature/<номер>-<коротка-назва>
   ```
4. Роби невеликі коміти з зрозумілими повідомленнями.
5. Запуш гілку та відкрий Pull Request у `main`. В описі напиши `Closes #<номер>`.
6. Дочекайся рев'ю. Не пуш напряму в `main`.

Перед PR переконайся, що:
- `alembic upgrade head` проходить на чистій базі;
- застосунок стартує, а змінені endpoints перевірено в `/docs`;
- немає секретів у коді та комітах;
- перевіряється, що ресурс належить поточному користувачу (дані різних користувачів не змішуються).

## Корисні посилання

- [PLAN.md](PLAN.md): план робіт і порядок задач
- [Issues](https://github.com/Bohdan778/taskflow/issues): список задач
- FastAPI: https://fastapi.tiangolo.com/
- SQLAlchemy 2.0: https://docs.sqlalchemy.org/en/20/
- Alembic: https://alembic.sqlalchemy.org/
