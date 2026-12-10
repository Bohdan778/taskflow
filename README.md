# TaskFlow

Персональна система управління завданнями, часом і звичками. Зараз це backend на FastAPI і каркас frontend на React (`frontend/`, див. [Frontend](#frontend)); є Telegram-бот: прив'язка акаунта, команди для завдань та розкладу і нагадування (див. [Telegram-бот](#telegram-бот)); можна підключити Google-акаунт (див. [Google Calendar](#google-calendar)); AI-асистент і синхронізація з Google заплановані (див. [PLAN.md](PLAN.md)).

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

Обов'язкові змінні: `DATABASE_URL` (`postgresql+asyncpg://postgres:ТВІЙ_ПАРОЛЬ@localhost:5432/taskflow`) і `SECRET_KEY` (мін. 16 символів). Необов'язкові (є значення за замовчуванням): `ENV` (`dev`/`test`/`prod`), `ACCESS_TOKEN_EXPIRE_MINUTES` (30), `REFRESH_TOKEN_EXPIRE_DAYS` (14), `CORS_ORIGINS` (через кому, за замовчуванням `http://localhost:5173`), `REDIS_URL` (брокер фонового worker, за замовчуванням `redis://localhost:6379/0`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` і `CREDENTIALS_ENCRYPTION_KEY` (див. [Google Calendar](#google-calendar)).

Усі налаштування читаються лише через `app/core/config.py`; решта коду не звертається до `os.environ`.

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

- Swagger UI (інтерактивна документація): http://localhost:8000/docs
- OpenAPI JSON: http://localhost:8000/openapi.json

### 8. Перевірити, що все працює

Відкрий http://localhost:8000/docs, виконай `POST /api/v1/auth/register`, потім `POST /api/v1/auth/login`. Отриманий токен вставляється в кнопку **Authorize** вгорі сторінки; після цього доступні захищені endpoints (`/api/v1/users/me`, `/api/v1/tasks`, `/api/v1/habits`, `/api/v1/schedule`, `/api/v1/analytics/overview`, `/api/v1/analytics/period`).

Налаштування користувача: `GET`/`PATCH /api/v1/users/me/settings`. Часовий пояс (`timezone`) задається IANA-назвою з урахуванням регістру, наприклад `Europe/Kyiv`. Новий користувач отримує `UTC`; у вебзастосунку пояс видно й можна змінити в **Settings → Time zone** (список IANA-поясів браузера, плюс `UTC` і кнопка «Use this device's time zone»). Дати зберігаються в UTC, а показуються в часовому поясі користувача; усі моменти часу в API (зокрема `created_at`) мають зсув. Робочі години `work_day_start` / `work_day_end` (місцевий час без зсуву, типово `09:00`–`18:00`, кінець пізніше за початок; кінець `00:00` означає кінець дня, тобто опівніч, і дає години `16:00`–`00:00`; нічні години на кшталт `22:00`–`06:00` не підтримуються) і робочі дні `work_days` (ISO: 1 = понеділок … 7 = неділя, типово `[1,2,3,4,5]`).

Вільні слоти: `GET /api/v1/schedule/free-slots?start=…&end=…&min_duration=30`. Повертає проміжки в межах робочих годин і днів користувача (у його часовому поясі, з урахуванням переходу на літній час), не зайняті його подіями, тривалістю щонайменше `min_duration` хвилин (типово 30). `start`/`end` з часовим поясом, діапазон до 31 дня; відповідь в UTC. `work_start` / `work_end` у запиті замінюють збережені години лише для цього запиту. Якщо робочий день закінчується о `00:00`, слоти доходять до опівночі (24:00).

Події за період: `GET /api/v1/schedule?start=…&end=…` повертає лише події, що перетинаються з `[start, end)` (обидві межі необов'язкові; без них — усі події).

Звички: `POST /api/v1/habits/{id}/logs?log_date=YYYY-MM-DD` відмічає день, `DELETE` на тому ж шляху скасовує відмітку (404 «Mark not found» з кодом `mark_not_found`, якщо дня не відмічено). Якщо звички немає або вона чужа, усі маршрути `/habits/{id}` відповідають 404 з кодом `habit_not_found`, а не `not_found`, як інші ресурси: так клієнт відрізняє видалену звичку від невідміченого дня. Без `log_date` береться «сьогодні» в часовому поясі користувача з налаштувань; від нього ж рахуються серії (`GET /habits/{id}/stats`; `GET /habits` віддає `current_streak` і `longest_streak` кожної звички одним запитом) і заборона відмічати майбутні дні. Повторна відмітка того самого дня дає 409. `logs` у `GET /habits` йдуть за датою (`log_date` за зростанням).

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
| `habits` | для кожної звички: `marks` — відмітки в днях періоду; `current_streak` і `longest_streak` — серії до «сьогодні» користувача, як у `GET /habits/{id}/stats` |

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

Health check worker: `celery inspect ping` через Redis (у `docker-compose.yml`). PostgreSQL з compose слухає `127.0.0.1:5433`, Redis `127.0.0.1:6379` (змінні `COMPOSE_POSTGRES_PORT`, `COMPOSE_REDIS_PORT`). Паролі в compose лише для локальної роботи. API і frontend у контейнерах, а також production-конфігурацію додасть #40.

**Часовий пояс бази (#189).** Сесії застосунку, worker, бота й Alembic працюють в UTC незалежно від `TimeZone` сервера (`app/core/database.py`): SQL, що бере дату чи час без поясу від `timestamptz` (`::date`, `date_trunc`, приведення до `timestamp`), рахує їх в UTC. PostgreSQL з compose запущено з `-c timezone=UTC`, щоб і `psql`, і дампи бачили UTC; production-конфігурація (#40) має зберегти цей прапорець або задати `ALTER DATABASE taskflow SET TimeZone = 'UTC'`. Локальна PostgreSQL може працювати в іншому поясі (на Windows зазвичай `Europe/Kiev`), застосунку це не заважає. Усі колонки з часом мають `DateTime(timezone=True)`, а `tests/test_database_timezone.py` не пропустить колонку без поясу. Старі міграції `c4d8e1f0a9b2` і `a8c2e4f6b0d1` переводять колонки без поясу в `timestamptz` і читають їх у поясі самої бази: `now()` заповнював їх саме в ньому, тож Alembic запам'ятовує цей пояс, перш ніж перемкнути сесію на UTC. SQL-скрипт з `alembic upgrade --sql` з'єднання не має: він виконується в поясі сесії того, хто його запускає, і старі міграції в ньому читають значення саме в цьому поясі, тож запускай його в поясі, в якому працювала база. Базу, що ще нижче `a8c2e4f6b0d1`, спершу мігруй (`alembic upgrade head`), а вже потім запускай новий код і міняй `TimeZone` бази: новий код пише `now()` в UTC, і такі рядки, як і всі старі після зміни поясу, міграція прочитала б не в тому поясі.

Worker поруч з API на хості (та сама база з `.env`), Redis з compose:

```bash
docker compose up -d redis
celery -A app.worker:celery_app worker -B --loglevel=INFO    # Windows: додай --pool=solo
celery -A app.worker:celery_app inspect ping                 # перевірка
```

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

**Прив'язка.** У застосунку **Settings → Telegram → Connect Telegram** дає одноразове посилання `t.me/<бот>?start=<токен>` на 10 хвилин (`TELEGRAM_LINK_TOKEN_TTL_MINUTES`, 1–1440). Відповідь містить `expires_at` і `expires_in` (секунди): картка рахує строк від моменту відповіді, тож годинник комп'ютера, що відстає чи поспішає, на нього не впливає. Telegram відкриває бота, кнопка **Start** надсилає `/start <токен>`, і бот прив'язує цей Telegram до акаунта. Токен спрацьовує один раз; нове посилання скасовує попереднє; у базі лише SHA-256 токена. Якщо цей Telegram уже прив'язаний до іншого акаунта, прив'язка переходить на новий. `/start` у групі бот ігнорує. API: `GET /api/v1/telegram` (статус і чи налаштований бот), `POST /api/v1/telegram/link-token` (503 без бота), `DELETE /api/v1/telegram` (відв'язати).

**Команди.** Працюють лише в приватному чаті і лише з прив'язаним Telegram (інакше бот просить прив'язати акаунт у Settings). Дні й час показані в часовому поясі з Settings. Відповіді англійською, довгі списки обрізаються рядком `…and N more in TaskFlow.`; якщо щось пішло не так, бот відповідає `Something went wrong. Try again in a minute.`

- `/today`: відкриті задачі (todo, in progress), які треба зробити сьогодні (за часом), потім прострочені (найстаріші першими), до 20, і сьогоднішні події.
- `/tasks`: відкриті задачі за пріоритетом (`P1` найважливіший), до 20.
- `/add <назва> [!1-!5] [дата] [час]`: нова задача.
- `/done <id>` (або `/done #id`): позначити задачу виконаною.
- `/schedule`: події на найближчі 7 днів, згруповані за днями.
- `/help`: список команд.

Під списками `/today` і `/tasks` бот показує кнопки `✓ #id` (по 4 в ряд, до 20): натискання робить те саме, що `/done id`, а результат приходить новим повідомленням, сам список не змінюється.

`/add`: після назви можна додати в будь-якому порядку (по одному кожного виду) пріоритет `!1`–`!5` (1 найвищий, за замовчуванням 3), дату (`today`, `tomorrow`, `сьогодні`, `завтра`, `DD.MM`, `DD.MM.YYYY`, `YYYY-MM-DD`) і час `HH:MM`. Дата без часу означає 23:59, час без дати означає сьогодні, `DD.MM`, що вже минуло цього року, означає наступний рік. Токени читаються з кінця: якщо токен того ж виду трапився вдруге, він і все перед ним лишаються в назві (`/add Звіт !1 !2` дає назву `Звіт !1` і пріоритет 2). Кінцевий токен, схожий на дату чи час, але некоректний (`31.02`, `25:00`), дає помилку, а не стає частиною назви; так само `!0` і `!6` дають помилку про пріоритет.

```text
/add Купити хліб
/add Звіт !1 завтра 18:00
/add Оплатити інтернет 10.12
```

### Нагадування

Нагадування в Telegram (#32) створює worker (`app/modules/reminders/service.py`, beat раз на хвилину), тож потрібні запущений worker з `-B`, прив'язаний Telegram і змінні `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` у самого worker (у compose він бере їх з оточення, як і бот). Без бота чи без прив'язки нагадування не створюються. Час у тексті показано в поясі з Settings.

- **Дедлайн задачі:** за `task_due_lead_minutes` (60) до `due_at`, для задач у todo чи in progress.
- **Початок події:** за `event_start_lead_minutes` (15) до `start_time`.
- **Ранковий план:** о `work_day_start` у робочі дні (`work_days`), той самий список, що й `/today`, на день плану, навіть якщо план прийшов уже після опівночі.
- **Вечірній підсумок:** о `work_day_end` у робочі дні: що виконано за день, що лишилося відкритим (з простроченим), скільки подій завтра. Кінець о 00:00 означає опівніч після робочого дня, і підсумок буде про цей день. Якщо підсумок надіслано вже наступного дня (кінець о 00:00 або запізнілий підсумок), події наступного дня в ньому підписано «Today», бо той день уже настав.

Нагадування, пропущене, поки worker не працював, приходить один раз до дедлайну чи початку події, а після них уже ні. Ранковий план і вечірній підсумок приходять щонайбільше на годину пізніше, інакше не приходять; ця година діє і через північ (план о 23:30 ще прийде о 00:10). Якщо Telegram недоступний або відповів 429, спроба повторюється через 1, 2, 4, 8 хв (після 429 не раніше, ніж через вказаний Telegram `retry_after`). Нагадування про дедлайн чи подію, повтор якого припав уже після дедлайну чи початку, не надсилається, а позначається як failed з `expired` у `last_error`. Ранковий план і вечірній підсумок повтори не обрізають: годинний ліміт діє лише на їх створення, а запізнілий план усе ще корисний. Кожне нагадування надсилається один раз, і повторний запуск його не дублює. Якщо дедлайн перенести, прийде нове нагадування, а якщо змінити лише «за скільки хвилин», то ні.

Керування: `PATCH /api/v1/users/me/settings` з полями `remind_task_due`, `task_due_lead_minutes` (1–1440), `remind_event_start`, `event_start_lead_minutes` (1–1440), `morning_plan`, `evening_summary`. У вебзастосунку це картка **Settings → Reminders**: чотири перемикачі й «за скільки хвилин» для задач і подій. Поки Telegram не прив'язаний, вона неактивна з поясненням.

## Google Calendar

Користувач підключає свій Google-акаунт у **Settings → Google Calendar** (#38). Поки що це лише підключення: події TaskFlow у Google ще не потрапляють, це задача #39. Без налаштувань нижче все інше працює як звичайно, а картка каже, що Google Calendar на цьому сервері не налаштований.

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

**Зберігання.** Таблиця `integrations`: по одному рядку на користувача і сервіс, зі станом (`connected` або `reconnect_required`) і даними синхронізації (`last_synced_at`, `last_error`; їх заповнюватиме #39). Зберігається лише refresh token, зашифрований ключем `CREDENTIALS_ENCRYPTION_KEY` (Fernet), якого в базі немає. Ключ не губи і не міняй без потреби: з іншим ключем збережені токени не прочитати, і користувачам доведеться підключитися знову.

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
| `npm run lint` | ESLint |
| `npm run format` / `format:check` | Prettier (з сортуванням Tailwind-класів) |
| `npm run typecheck` | TypeScript без збірки |
| `npm test` | Vitest + Testing Library |
| `npm run gen:api` | типи API з `openapi.json` у `src/lib/api/schema.d.ts` |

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

`/tasks` (`src/features/tasks/`) показує завдання дошкою з колонками To do / In progress / Done або таблицею (`?view=list`). Архівні завдання не показуються. Фільтри теж живуть в URL: `?project=<id>` або `?project=none` (без проєкту), `?priority=1,2`, `?due=overdue` (кнопка **Overdue**: відкриті задачі з `due_at` до початку сьогодні в часовому поясі з налаштувань, як `overdue` на dashboard; сюди веде «N more overdue»; поки фільтр увімкнений, **Add task** сховано, бо нова задача без дедлайну одразу зникла б). Пріоритет показується як P1…P5, де P1 найвищий.

- **Порядок.** Дошка завантажує всі завдання трьох статусів одним запитом (`GET /tasks?status=…&sort=position`), а фільтри застосовуються на сторінці. Переміщення шле `PATCH /tasks/reorder` з `after_id` картки над місцем вставки. Сервер ставить завдання одразу під неї, тому порядок той самий і з увімкненим фільтром, і після перезавантаження.
- **Optimistic update.** Картка переїжджає одразу. Якщо сервер відмовив, вона повертається на місце, а над дошкою з'являється помилка з назвою завдання. Коли не лишається переміщень у польоті, дошка перезавантажується, щоб узяти позиції від сервера.
- **Перетягування** (dnd-kit): миша тягне всю картку (клік лишається кліком), палець після довгого натискання, клавіатура через ручку картки (Space, стрілки, Space або Escape). Для тих, хто не може перетягувати (WCAG 2.5.7), меню картки має Move up / Move down / Move to <колонка>.
- **Швидке створення** («Add task» унизу To do): Enter створює завдання і лишає поле відкритим для наступного. На відфільтрованій дошці нове завдання отримує обраний проєкт і пріоритет, який фільтр показує.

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
- **frontend**: ESLint, Prettier, відповідність `schema.d.ts` до `openapi.json`, TypeScript, Vitest, збірка.

Окремий workflow **Windows** (`.github/workflows/windows.yml`) на `windows-latest` запускає лише `frontend/vitest.drive-letter.test.ts`: тест, що Vitest, запущений з теки з малою літерою диска (`c:\…`), завантажує себе один раз (#104). На Ubuntu цей тест пропускається. Workflow запускається не на кожен PR, а лише коли змінено те, від чого тест залежить: файли в корені `frontend/` (зокрема `package-lock.json` і `vite.config.ts`), `frontend/src/test/`, `frontend/src/lib/env*` або сам workflow. Крім того, щопонеділка о 06:00 UTC він запускається на `main`: так видно поломки, що приходять ззовні репозиторію (нова версія Node 24.x чи образу `windows-latest`). Про невдалий запуск за розкладом GitHub повідомляє того, хто останнім змінював рядок `cron`. Версія Node у `windows.yml` і `ci.yml` однакова: змінюйте її в обох. Вручну для будь-якої гілки, що містить цей workflow: `gh workflow run windows.yml --ref <гілка>`. Не робіть його обов'язковою перевіркою (required check) у захисті гілки: на PR без цих змін він не запускається, і обов'язкова перевірка чекала б на нього вічно.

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
