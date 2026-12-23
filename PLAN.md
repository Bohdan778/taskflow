# TaskFlow — план роботи

Джерело: `TaskFlow_Technical_Specification_v1.0.docx`. Задачі: https://github.com/Bohdan778/taskflow/issues (#N нижче — посилання на issues).

## Де ми зараз (20.12.2026)

- **Зроблено:** Phase 1–3 (MVP), базовий Telegram з Phase 4 ([#29](https://github.com/Bohdan778/taskflow/issues/29)–[#32](https://github.com/Bohdan778/taskflow/issues/32), [#169](https://github.com/Bohdan778/taskflow/issues/169), офіційний бот у коді — PR [#196](https://github.com/Bohdan778/taskflow/issues/196)) і Phase 6 Google Calendar ([#38](https://github.com/Bohdan778/taskflow/issues/38), [#39](https://github.com/Bohdan778/taskflow/issues/39)). Історія — у розділі [«Зроблені кроки»](#зроблені-кроки-06) внизу.
- **Зроблено 13–20.12:** Етап 1 (виправлення з рев'ю, [#251](https://github.com/Bohdan778/taskflow/issues/251)–[#254](https://github.com/Bohdan778/taskflow/issues/254)), Етап 2 — уся Phase 7a ([#229](https://github.com/Bohdan778/taskflow/issues/229)–[#241](https://github.com/Bohdan778/taskflow/issues/241), [#148](https://github.com/Bohdan778/taskflow/issues/148)), безпека вкладень ([#262](https://github.com/Bohdan778/taskflow/issues/262), [#332](https://github.com/Bohdan778/taskflow/issues/332), [#333](https://github.com/Bohdan778/taskflow/issues/333)), переробка трекера звичок [#263](https://github.com/Bohdan778/taskflow/issues/263), редизайн сайту [#280](https://github.com/Bohdan778/taskflow/issues/280), вкладення, автоархів і картка по центру ([#256](https://github.com/Bohdan778/taskflow/issues/256)–[#258](https://github.com/Bohdan778/taskflow/issues/258)); у черзі Артема — [#200](https://github.com/Bohdan778/taskflow/issues/200)–[#203](https://github.com/Bohdan778/taskflow/issues/203), [#271](https://github.com/Bohdan778/taskflow/issues/271), [#313](https://github.com/Bohdan778/taskflow/issues/313).
- **Відкрито:** 47 issues, відкритих PR немає. Нове в плані: [#335](https://github.com/Bohdan778/taskflow/issues/335), [#329](https://github.com/Bohdan778/taskflow/issues/329), [#328](https://github.com/Bohdan778/taskflow/issues/328), [#330](https://github.com/Bohdan778/taskflow/issues/330) (хвости з security review [#241](https://github.com/Bohdan778/taskflow/issues/241)).
- **Далі:** основна черга — Canvas. Етап 0 зроблено ([#249](https://github.com/Bohdan778/taskflow/issues/249), [#214](https://github.com/Bohdan778/taskflow/issues/214), спайк [#213](https://github.com/Bohdan778/taskflow/issues/213): React Flow підходить, звіт [docs/canvas/spike-213.md](docs/canvas/spike-213.md)), етап A: [#215](https://github.com/Bohdan778/taskflow/issues/215) і [#216](https://github.com/Bohdan778/taskflow/issues/216) зроблено, наступна [#217](https://github.com/Bohdan778/taskflow/issues/217).
- **Дві черги паралельно:**
  - **Основна черга** (Богдан): Canvas → хвости security review → AI → вхід і акаунт → хост і деплой.
  - **Черга Артема** (Telegram, tsiakartem-sys): [#204](https://github.com/Bohdan778/taskflow/issues/204), [#175](https://github.com/Bohdan778/taskflow/issues/175), [#199](https://github.com/Bohdan778/taskflow/issues/199), [#391](https://github.com/Bohdan778/taskflow/issues/391) (підтвердження входу через бота, друга частина #210).

## Принципи виконання

1. **Не переписувати з нуля.** Розвиваємо наявний FastAPI-backend, рефакторимо поступово.
2. **Тести раніше за зміни схеми.** Спочатку тест, потім міграція, яка чіпає дані.
3. **Міграції тільки staged:** nullable → backfill → NOT NULL. Старі поля видаляємо лише після перенесення даних.
4. **Один PR на одну задачу**, гілка `feature/<номер>-<назва>`, `Closes #N` в описі. Після кожного PR: `alembic upgrade head` на чистій БД, `pytest` і Vitest зелені.
5. **Definition of Done** (Додаток B ТЗ): сценарій → API-контракт і валідація → перевірка власності ресурсу → міграція → тести (успіх і помилки) → loading/empty/error на frontend → OpenAPI → нічого не зламано.
6. **Порядок фаз:** MVP завершено, тож Telegram, AI і Google Calendar вже можна розвивати. Хост і деплой (Phase 7b) — у самому кінці, коли буде куплено сервер: усе, що можна зробити кодом без сервера, зроблено раніше (Phase 7a).
7. **Черги не правлять ті самі файли одночасно.** `app/modules/telegram/` і `app/modules/notifications/channels.py` — у черзі Артема. Якщо задачі основної черги треба їх змінити, домовляємося заздалегідь (так було з [#230](https://github.com/Bohdan778/taskflow/issues/230), [#232](https://github.com/Bohdan778/taskflow/issues/232), [#234](https://github.com/Bohdan778/taskflow/issues/234) і [#313](https://github.com/Bohdan778/taskflow/issues/313)).

## Дерево задач у порядку виконання

Номер перед задачею — черговість у своїй черзі. «Після» — що має бути змерджено раніше, «блокує» — що чекає на цю задачу.

### Основна черга

- **Етап 1. Виправлення з рев'ю коду 13.12** (зроблено 13–14.12; усі — частина [#43](https://github.com/Bohdan778/taskflow/issues/43); малі, незалежні від сервера)
  - [x] **1.** [#252](https://github.com/Bohdan778/taskflow/issues/252) Argon2 у пулі потоків, щоб вхід і реєстрація не блокували event loop. Першим: блокує [#254](https://github.com/Bohdan778/taskflow/issues/254) і [#237](https://github.com/Bohdan778/taskflow/issues/237), які рахують хеш тим самим шляхом
  - [x] **2.** [#254](https://github.com/Bohdan778/taskflow/issues/254) Однаковий час відповіді входу для відомого й невідомого email. Після [#252](https://github.com/Bohdan778/taskflow/issues/252); доповнює [#236](https://github.com/Bohdan778/taskflow/issues/236)
  - [x] **3.** [#251](https://github.com/Bohdan778/taskflow/issues/251) Email без урахування регістру. Міграція з унікальним індексом на `lower(email)`, перед нею перевірка дублікатів
  - [x] **4.** [#253](https://github.com/Bohdan778/taskflow/issues/253) Обмеження довжини описів задач, звичок і подій. Блокує [#203](https://github.com/Bohdan778/taskflow/issues/203) (Telegram); ліміт тіла запиту переходить у [#235](https://github.com/Bohdan778/taskflow/issues/235)
- **Етап 2. Phase 7a: код і конфіг без сервера** (зроблено 15–20.12; мітка `phase-7-production`, зонтики [#40](https://github.com/Bohdan778/taskflow/issues/40)–[#44](https://github.com/Bohdan778/taskflow/issues/44))
  - **2.1 Безпека** ([#43](https://github.com/Bohdan778/taskflow/issues/43))
    - [x] **5.** [#236](https://github.com/Bohdan778/taskflow/issues/236) Rate limiting: логін, реєстрація, чутливі endpoints. Блокує [#210](https://github.com/Bohdan778/taskflow/issues/210) і [#241](https://github.com/Bohdan778/taskflow/issues/241)
    - [x] **6.** [#237](https://github.com/Bohdan778/taskflow/issues/237) Зміна пароля і завершення сесій. Після [#252](https://github.com/Bohdan778/taskflow/issues/252); пов'язано з [#207](https://github.com/Bohdan778/taskflow/issues/207), [#208](https://github.com/Bohdan778/taskflow/issues/208)
    - [x] **7.** [#230](https://github.com/Bohdan778/taskflow/issues/230) Структуровані JSON-логи без секретів ([#41](https://github.com/Bohdan778/taskflow/issues/41), [#43](https://github.com/Bohdan778/taskflow/issues/43))
  - **2.2 Образи, compose, проксі** ([#40](https://github.com/Bohdan778/taskflow/issues/40), [#41](https://github.com/Bohdan778/taskflow/issues/41), [#42](https://github.com/Bohdan778/taskflow/issues/42), [#44](https://github.com/Bohdan778/taskflow/issues/44))
    - [x] **8.** [#229](https://github.com/Bohdan778/taskflow/issues/229) Health checks `/health` і `/health/ready`. Блокує [#232](https://github.com/Bohdan778/taskflow/issues/232)
    - [x] **9.** [#231](https://github.com/Bohdan778/taskflow/issues/231) Prod-конфіг і перевірки при старті `ENV=prod`
    - [x] **10.** [#148](https://github.com/Bohdan778/taskflow/issues/148) Розбиття бандла фронтенду. Перед [#233](https://github.com/Bohdan778/taskflow/issues/233) і Canvas ([#213](https://github.com/Bohdan778/taskflow/issues/213) піде окремим lazy-маршрутом)
    - [x] **11.** [#233](https://github.com/Bohdan778/taskflow/issues/233) Production-образ frontend. Після [#148](https://github.com/Bohdan778/taskflow/issues/148)
    - [x] **12.** [#232](https://github.com/Bohdan778/taskflow/issues/232) Production-образ backend (API, worker, bot). Після [#229](https://github.com/Bohdan778/taskflow/issues/229)
    - [x] **13.** [#234](https://github.com/Bohdan778/taskflow/issues/234) `docker-compose.prod.yml`. Після [#229](https://github.com/Bohdan778/taskflow/issues/229), [#231](https://github.com/Bohdan778/taskflow/issues/231), [#232](https://github.com/Bohdan778/taskflow/issues/232), [#233](https://github.com/Bohdan778/taskflow/issues/233); тут з'являється сервіс `bot`, потрібний для [#175](https://github.com/Bohdan778/taskflow/issues/175)
    - [x] **14.** [#235](https://github.com/Bohdan778/taskflow/issues/235) Caddy локально. Після [#234](https://github.com/Bohdan778/taskflow/issues/234); разом з лімітом тіла запиту з [#253](https://github.com/Bohdan778/taskflow/issues/253)
    - [x] **15.** [#238](https://github.com/Bohdan778/taskflow/issues/238) Скрипти бекапу й відновлення. Після [#234](https://github.com/Bohdan778/taskflow/issues/234)
    - [x] **16.** [#239](https://github.com/Bohdan778/taskflow/issues/239) Збірка образів у GHCR без деплою. Після [#232](https://github.com/Bohdan778/taskflow/issues/232), [#233](https://github.com/Bohdan778/taskflow/issues/233)
    - [x] **17.** [#240](https://github.com/Bohdan778/taskflow/issues/240) README «Production». Після [#234](https://github.com/Bohdan778/taskflow/issues/234), [#235](https://github.com/Bohdan778/taskflow/issues/235), [#238](https://github.com/Bohdan778/taskflow/issues/238)
  - **2.3 Перевірка**
    - [x] **18.** [#241](https://github.com/Bohdan778/taskflow/issues/241) Security review перед продом. Останнім у 7a: після [#230](https://github.com/Bohdan778/taskflow/issues/230), [#231](https://github.com/Bohdan778/taskflow/issues/231), [#236](https://github.com/Bohdan778/taskflow/issues/236), [#237](https://github.com/Bohdan778/taskflow/issues/237) і [#251](https://github.com/Bohdan778/taskflow/issues/251)–[#254](https://github.com/Bohdan778/taskflow/issues/254)
  - **2.4 Безпека вкладень** (знайдено в рев'ю вкладень [#258](https://github.com/Bohdan778/taskflow/issues/258))
    - [x] **18a.** [#262](https://github.com/Bohdan778/taskflow/issues/262) Відмова старим doc/xls/ppt з макросами
    - [x] **18b.** [#332](https://github.com/Bohdan778/taskflow/issues/332) Макроси LibreOffice в odt/ods/odp
    - [x] **18c.** [#333](https://github.com/Bohdan778/taskflow/issues/333) OLE і DDE в RTF, OLE/ActiveX і зовнішні посилання в OOXML і ODF
- **Етап 3. Canvas (Phase 8, мітка `phase-8-canvas`)** — epic [#212](https://github.com/Bohdan778/taskflow/issues/212), спека [docs/canvas/spec.md](docs/canvas/spec.md), етапи й PR [docs/canvas/plan.md](docs/canvas/plan.md). Відкриті питання з [#212](https://github.com/Bohdan778/taskflow/issues/212) закрито 20.12 (розд. 12 спеки), спайк — [docs/canvas/spike-213.md](docs/canvas/spike-213.md)
  - [x] **19.** [#249](https://github.com/Bohdan778/taskflow/issues/249) Видалення задачі в деталях задачі. До [#217](https://github.com/Bohdan778/taskflow/issues/217): A3 розраховує на видалення з деталей
  - **Етап 0**
    - [x] **20.** [#213](https://github.com/Bohdan778/taskflow/issues/213) Спайк React Flow (без мерджу в main). Паралельно з [#214](https://github.com/Bohdan778/taskflow/issues/214)
    - [x] **21.** [#214](https://github.com/Bohdan778/taskflow/issues/214) Деталі задачі відкриваються не лише з `/tasks`
  - **Етап A. Полотно задач**
    - [x] **22.** [#215](https://github.com/Bohdan778/taskflow/issues/215) A1 backend: полотна, картки, пакетний `/changes`. Після [#213](https://github.com/Bohdan778/taskflow/issues/213), [#214](https://github.com/Bohdan778/taskflow/issues/214)
    - [x] **23.** [#216](https://github.com/Bohdan778/taskflow/issues/216) A2 список полотен. Після [#215](https://github.com/Bohdan778/taskflow/issues/215)
    - [ ] **24.** [#217](https://github.com/Bohdan778/taskflow/issues/217) A3 редактор полотна. Після [#216](https://github.com/Bohdan778/taskflow/issues/216) і [#249](https://github.com/Bohdan778/taskflow/issues/249)
  - **Етап B. Організація** (після [#217](https://github.com/Bohdan778/taskflow/issues/217))
    - [ ] **25.** [#218](https://github.com/Bohdan778/taskflow/issues/218) B1 секції
    - [ ] **26.** [#219](https://github.com/Bohdan778/taskflow/issues/219) B2 секції проєктів. Після [#218](https://github.com/Bohdan778/taskflow/issues/218)
    - [ ] **27.** [#220](https://github.com/Bohdan778/taskflow/issues/220) B3 Quick Create. Може йти паралельно з [#218](https://github.com/Bohdan778/taskflow/issues/218) і [#219](https://github.com/Bohdan778/taskflow/issues/219)
    - [ ] **28.** [#221](https://github.com/Bohdan778/taskflow/issues/221) B4 з'єднання. Може йти паралельно з [#218](https://github.com/Bohdan778/taskflow/issues/218) і [#219](https://github.com/Bohdan778/taskflow/issues/219)
  - **Етап C. Вільний whiteboard**
    - [ ] **29.** [#222](https://github.com/Bohdan778/taskflow/issues/222) C1 нотатки й «Convert to task». Після [#217](https://github.com/Bohdan778/taskflow/issues/217)
    - [ ] **30.** [#223](https://github.com/Bohdan778/taskflow/issues/223) C2 фігури. Після [#222](https://github.com/Bohdan778/taskflow/issues/222)
    - [ ] **31.** [#224](https://github.com/Bohdan778/taskflow/issues/224) C3 олівець і гумка. Після [#222](https://github.com/Bohdan778/taskflow/issues/222)
    - [ ] **32.** [#225](https://github.com/Bohdan778/taskflow/issues/225) C4 undo/redo, копіювання, шари. Після [#218](https://github.com/Bohdan778/taskflow/issues/218), [#219](https://github.com/Bohdan778/taskflow/issues/219), [#221](https://github.com/Bohdan778/taskflow/issues/221), [#222](https://github.com/Bohdan778/taskflow/issues/222), [#223](https://github.com/Bohdan778/taskflow/issues/223), [#224](https://github.com/Bohdan778/taskflow/issues/224)
  - **Етап D. Доведення**
    - [ ] **33.** [#226](https://github.com/Bohdan778/taskflow/issues/226) D1 Outline і доступність. Після [#225](https://github.com/Bohdan778/taskflow/issues/225)
    - [ ] **34.** [#227](https://github.com/Bohdan778/taskflow/issues/227) D2 телефон і вузькі екрани. Після [#225](https://github.com/Bohdan778/taskflow/issues/225)
    - [ ] **35.** [#228](https://github.com/Bohdan778/taskflow/issues/228) D3 швидкодія, README, ручне проходження. Після [#226](https://github.com/Bohdan778/taskflow/issues/226), [#227](https://github.com/Bohdan778/taskflow/issues/227)
- **Етап 4. Хвости security review** (з [#241](https://github.com/Bohdan778/taskflow/issues/241), PR [#327](https://github.com/Bohdan778/taskflow/issues/327); усе Minor, перед продом не блокує). Після Canvas, щоб межі накрили й полотна
  - [ ] **36.** [#335](https://github.com/Bohdan778/taskflow/issues/335) Вкладення: звіряти локальні заголовки zip з центральним каталогом (OOXML і ODF). Мала й незалежна, можна взяти будь-коли, у тому ж `app/modules/tasks/files.py`, що й [#262](https://github.com/Bohdan778/taskflow/issues/262), [#332](https://github.com/Bohdan778/taskflow/issues/332), [#333](https://github.com/Bohdan778/taskflow/issues/333)
  - [ ] **37.** [#329](https://github.com/Bohdan778/taskflow/issues/329) Межі на списки й кількість даних: типовий `limit` для `GET /tasks`, межа для `GET /schedule`, ліміти кількості задач, подій, звичок (і полотен з Canvas), потокове скачування вкладень, складені FK. Перед [#34](https://github.com/Bohdan778/taskflow/issues/34): read-tools AI беруть ті самі списки
- **Етап 5. AI Assistant (Phase 5, мітка `phase-5-ai`)** — до старту: вибрати першого провайдера для BYOK (відкрите питання 3)
  - [ ] **38.** [#33](https://github.com/Bohdan778/taskflow/issues/33) Інтерфейс AIProvider, BYOK, шифрування ключів
  - [ ] **39.** [#34](https://github.com/Bohdan778/taskflow/issues/34) Read-tools (задачі, проєкти, календар, вільний час, аналітика). Після [#33](https://github.com/Bohdan778/taskflow/issues/33)
  - [ ] **40.** [#35](https://github.com/Bohdan778/taskflow/issues/35) Pending actions і підтвердження. Після [#34](https://github.com/Bohdan778/taskflow/issues/34)
  - [ ] **41.** [#36](https://github.com/Bohdan778/taskflow/issues/36) Чат `POST /api/v1/ai/chat` і UI `/assistant`. Після [#35](https://github.com/Bohdan778/taskflow/issues/35)
  - [ ] **42.** [#37](https://github.com/Bohdan778/taskflow/issues/37) Usage log, ліміти запитів і витрат. Після [#36](https://github.com/Bohdan778/taskflow/issues/36); ліміти — на тому ж механізмі, що [#236](https://github.com/Bohdan778/taskflow/issues/236)
- **Етап 6. Вхід і акаунт** (без мітки фази)
  - [ ] **43.** [#328](https://github.com/Bohdan778/taskflow/issues/328) Посилити автентифікацію після security review: блокування входу чужими спробами, `POST /auth/logout` на сервері, перехешування Argon2, довший `SECRET_KEY`, окремий ключ для OAuth state, прибрати `REFRESH_TOKEN_EXPIRE_DAYS`. Першою в етапі: ті самі файли auth, що в [#207](https://github.com/Bohdan778/taskflow/issues/207), [#208](https://github.com/Bohdan778/taskflow/issues/208). Пункт про 409 при реєстрації вирішується разом з [#208](https://github.com/Bohdan778/taskflow/issues/208)
  - [ ] **44.** [#207](https://github.com/Bohdan778/taskflow/issues/207) Складність пароля, злиті паролі, повтор пароля. Пов'язано з [#237](https://github.com/Bohdan778/taskflow/issues/237)
  - [ ] **45.** [#208](https://github.com/Bohdan778/taskflow/issues/208) Листи: підтвердження пошти, «Забули пароль?». Після [#207](https://github.com/Bohdan778/taskflow/issues/207) і [#251](https://github.com/Bohdan778/taskflow/issues/251); локально Mailpit, для production потрібен домен ([#244](https://github.com/Bohdan778/taskflow/issues/244))
  - [ ] **46.** [#210](https://github.com/Bohdan778/taskflow/issues/210) 2FA (TOTP, резервні коди). Після [#208](https://github.com/Bohdan778/taskflow/issues/208) і [#236](https://github.com/Bohdan778/taskflow/issues/236); підтвердження через Telegram винесене в [#391](https://github.com/Bohdan778/taskflow/issues/391) (черга Артема)
  - [ ] **47.** [#209](https://github.com/Bohdan778/taskflow/issues/209) «Увійти через Google». Після [#208](https://github.com/Bohdan778/taskflow/issues/208); для всіх користувачів — після [#206](https://github.com/Bohdan778/taskflow/issues/206)
  - [ ] **48.** [#211](https://github.com/Bohdan778/taskflow/issues/211) Passkeys. Після [#210](https://github.com/Bohdan778/taskflow/issues/210) і HTTPS ([#244](https://github.com/Bohdan778/taskflow/issues/244))
- **Етап 7. Phase 7b: хост і деплой** (мітка `phase-7b-host-deploy`) — у самому кінці, коли буде куплено сервер. Усе з 7a готове, тож етап можна почати будь-коли. Пункти [#330](https://github.com/Bohdan778/taskflow/issues/330) (хвости security review для сервера) розкладено по [#243](https://github.com/Bohdan778/taskflow/issues/243), [#244](https://github.com/Bohdan778/taskflow/issues/244), [#245](https://github.com/Bohdan778/taskflow/issues/245), [#246](https://github.com/Bohdan778/taskflow/issues/246) нижче; [#330](https://github.com/Bohdan778/taskflow/issues/330) закривається разом з ними
  - [ ] **49.** [#242](https://github.com/Bohdan778/taskflow/issues/242) Сервер Hetzner, SSH, firewall, домен, Docker. Після [#234](https://github.com/Bohdan778/taskflow/issues/234)
  - [ ] **50.** [#243](https://github.com/Bohdan778/taskflow/issues/243) Перший деплой prod-compose і перевірка даних БД. Після [#242](https://github.com/Bohdan778/taskflow/issues/242) (7a готова). З [#330](https://github.com/Bohdan778/taskflow/issues/330): IPv6 (без AAAA або IPv6 у `edge` і Caddy у `FORWARDED_ALLOW_IPS`), за бажання пароль Redis; `FORWARDED_ALLOW_IPS` з [#234](https://github.com/Bohdan778/taskflow/issues/234); для бота — токени з [#175](https://github.com/Bohdan778/taskflow/issues/175)
  - [ ] **51.** [#244](https://github.com/Bohdan778/taskflow/issues/244) HTTPS на домені через Caddy. Після [#243](https://github.com/Bohdan778/taskflow/issues/243). З [#330](https://github.com/Bohdan778/taskflow/issues/330): `/health/ready` зовні не відкривати або спільний клієнт Redis. Розблоковує [#175](https://github.com/Bohdan778/taskflow/issues/175), [#204](https://github.com/Bohdan778/taskflow/issues/204), [#211](https://github.com/Bohdan778/taskflow/issues/211)
  - [ ] **52.** [#245](https://github.com/Bohdan778/taskflow/issues/245) Бекапи на сервері, копія поза сервером. Після [#243](https://github.com/Bohdan778/taskflow/issues/243). З [#330](https://github.com/Bohdan778/taskflow/issues/330): шифрувати копію поза сервером (`age` чи `gpg` публічним ключем)
  - [ ] **53.** [#246](https://github.com/Bohdan778/taskflow/issues/246) CD: автодеплой після CI. Після [#243](https://github.com/Bohdan778/taskflow/issues/243). З [#330](https://github.com/Bohdan778/taskflow/issues/330): закріпити образи за `@sha256:` і actions за SHA, Dependabot
  - [ ] **54.** [#247](https://github.com/Bohdan778/taskflow/issues/247) Фінальна перевірка продакшну. Після [#244](https://github.com/Bohdan778/taskflow/issues/244), [#245](https://github.com/Bohdan778/taskflow/issues/245), [#246](https://github.com/Bohdan778/taskflow/issues/246)
  - [ ] **55.** [#206](https://github.com/Bohdan778/taskflow/issues/206) Google OAuth In production. Після [#247](https://github.com/Bohdan778/taskflow/issues/247); розблоковує [#209](https://github.com/Bohdan778/taskflow/issues/209) для всіх
  - Зонтики закриваються, коли закриті всі підзадачі з обох частин Phase 7: [#40](https://github.com/Bohdan778/taskflow/issues/40) Docker, [#41](https://github.com/Bohdan778/taskflow/issues/41) Proxy/HTTPS/health, [#42](https://github.com/Bohdan778/taskflow/issues/42) Бекапи, [#43](https://github.com/Bohdan778/taskflow/issues/43) Security hardening (зараз також [#328](https://github.com/Bohdan778/taskflow/issues/328), [#329](https://github.com/Bohdan778/taskflow/issues/329), [#330](https://github.com/Bohdan778/taskflow/issues/330), [#335](https://github.com/Bohdan778/taskflow/issues/335)), [#44](https://github.com/Bohdan778/taskflow/issues/44) CI/CD

### Черга Артема: Telegram (Phase 4, мітка `phase-4-telegram`)

Аналіз і план фішок — [#199](https://github.com/Bohdan778/taskflow/issues/199). Базовий бот готовий ([#29](https://github.com/Bohdan778/taskflow/issues/29)–[#32](https://github.com/Bohdan778/taskflow/issues/32), [#169](https://github.com/Bohdan778/taskflow/issues/169)), T1–T4 зроблено 13–15.12 разом з дрібними follow-up ([#271](https://github.com/Bohdan778/taskflow/issues/271), [#277](https://github.com/Bohdan778/taskflow/issues/277), [#279](https://github.com/Bohdan778/taskflow/issues/279), [#290](https://github.com/Bohdan778/taskflow/issues/290), [#295](https://github.com/Bohdan778/taskflow/issues/295), [#296](https://github.com/Bohdan778/taskflow/issues/296)), від'єднання Telegram при «Вийти скрізь» — [#313](https://github.com/Bohdan778/taskflow/issues/313). Відкритих PR по Telegram станом на 20.12 немає.

- [x] **T1.** [#200](https://github.com/Bohdan778/taskflow/issues/200) Оформлення повідомлень (HTML, групи, кнопки з назвами, оновлення на місці). Варіант A, англійська (відкрите питання 6 вирішено)
- [x] **T2.** [#202](https://github.com/Bohdan778/taskflow/issues/202) Кнопки «Done» і «відкласти» на нагадуваннях
- [x] **T3.** [#203](https://github.com/Bohdan778/taskflow/issues/203) Швидке додавання звичайним чи пересланим повідомленням, з тим самим лімітом опису, що в [#253](https://github.com/Bohdan778/taskflow/issues/253)
- [x] **T4.** [#201](https://github.com/Bohdan778/taskflow/issues/201) Звички в боті, на тих самих функціях сервісу, що й вкладка Today ([#263](https://github.com/Bohdan778/taskflow/issues/263))
- [ ] **T5.** [#204](https://github.com/Bohdan778/taskflow/issues/204) Mini App. Лишилось чекати HTTPS на сервері ([#244](https://github.com/Bohdan778/taskflow/issues/244))
- [ ] **T6.** [#175](https://github.com/Bohdan778/taskflow/issues/175) Офіційний бот. Код зроблено (PR [#196](https://github.com/Bohdan778/taskflow/issues/196)), сервіс `bot` є в `docker-compose.prod.yml` ([#234](https://github.com/Bohdan778/taskflow/issues/234)). Лишилось: бот у `@BotFather` і токени (ручні кроки), перевірка і закриття після [#243](https://github.com/Bohdan778/taskflow/issues/243) і [#244](https://github.com/Bohdan778/taskflow/issues/244)
- [ ] **T7.** [#391](https://github.com/Bohdan778/taskflow/issues/391) Підтвердження входу через бота «Це ви входите? [Так] [Ні]», друга частина [#210](https://github.com/Bohdan778/taskflow/issues/210). Після #210
- [#199](https://github.com/Bohdan778/taskflow/issues/199) закривається, коли закрито [#204](https://github.com/Bohdan778/taskflow/issues/204) ([#200](https://github.com/Bohdan778/taskflow/issues/200)–[#203](https://github.com/Bohdan778/taskflow/issues/203) уже закриті)

### Де черги чекають одна на одну

| Що | Чекає на | Чому |
|---|---|---|
| [#175](https://github.com/Bohdan778/taskflow/issues/175) (Артем) | [#243](https://github.com/Bohdan778/taskflow/issues/243), [#244](https://github.com/Bohdan778/taskflow/issues/244) (основна) | Постійна робота бота потребує сервера; prod-compose ([#234](https://github.com/Bohdan778/taskflow/issues/234)) уже є |
| [#204](https://github.com/Bohdan778/taskflow/issues/204) (Артем) | [#244](https://github.com/Bohdan778/taskflow/issues/244) (основна) | Mini App працює лише за HTTPS |
| [#391](https://github.com/Bohdan778/taskflow/issues/391) (Артем) | [#210](https://github.com/Bohdan778/taskflow/issues/210) (основна) | Підтвердження входу через бота завершує вхід, що чекає на другий крок з #210; Mini App ([#204](https://github.com/Bohdan778/taskflow/issues/204)) з увімкненою 2FA теж отримує `mfa_required` |
| [#328](https://github.com/Bohdan778/taskflow/issues/328) (основна) | — | `POST /auth/logout` на сервері: якщо зачепить Telegram, як «Вийти скрізь» у [#313](https://github.com/Bohdan778/taskflow/issues/313), попередити Артема перед PR |

Етап 7 (хост) можна підняти будь-коли, коли буде сервер: уся Phase 7a готова. Тоді бот і Mini App стануть доступні людям раніше за Canvas і AI.

## Граф залежностей (що лишилось)

```
#249 ─► #217
#212 (відповіді на питання) ─► #213
#213, #214 ─► #215 ─► #216 ─► #217 ─┬─► #218 ─► #219
                                    ├─► #220, #221
                                    └─► #222 ─► #223, #224
#218, #219, #221, #222, #223, #224 ─► #225 ─► #226, #227 ─► #228
#335                              (незалежна)
#215 (полотна) ─► #329 ─► #34
#33 ─► #34 ─► #35 ─► #36 ─► #37
#328 ─► #207 ─► #208 ─► #209, #210 ─► #211
#242 ─► #243 ─► #244 ─► #245, #246 ─► #247 ─► #206 ─► #209 (для всіх)
#330 ─► пункти в #243, #244, #245, #246
#244 ─► #175, #204, #211, #208 (листи в production)
```

## Основні ризики та що з ними робити

| Ризик | Дія |
|---|---|
| Міграція `user_id` у `tasks` падає на наявних даних | Перевірити в [#2](https://github.com/Bohdan778/taskflow/issues/2) до будь-яких нових міграцій (зроблено) |
| `due_date` → `due_at` губить дані | Явне правило перенесення (кінець дня UTC), тест на даних, `due_date` не видаляти в тій самій міграції (зроблено) |
| Історична аналітика без історії статусів | Робити [#5](https://github.com/Bohdan778/taskflow/issues/5) рано; для вже виконаних завдань створити початковий запис історії (зроблено) |
| PATCH ставить `null` у NOT NULL поле | [#8](https://github.com/Bohdan778/taskflow/issues/8): `exclude_unset` + тести |
| Race condition перетину подій | [#23](https://github.com/Bohdan778/taskflow/issues/23): exclusion constraint, конкурентний тест |
| Часові пояси | Зберігати UTC, показувати в timezone користувача ([#10](https://github.com/Bohdan778/taskflow/issues/10)); тести на межі доби |
| AI виконує небажану дію | Тільки pending action + повторна серверна валідація ([#35](https://github.com/Bohdan778/taskflow/issues/35)) |
| Розповзання scope | Не створювати порожні модулі; нове — окремими issues; Canvas — лише в межах розд. 4 спеки |
| Дві черги правлять ті самі файли | Принцип 7; Telegram-задачі строго по одній |
| Міграція `lower(email)` падає на дублікатах ([#251](https://github.com/Bohdan778/taskflow/issues/251)) | Спершу запит на дублікати, рішення, що з ними робити, лише потім індекс (зроблено) |
| Telegram-фішки без сервера ніхто, крім розробника, не бачить | 7a готова, тож 7b можна почати, щойно буде сервер (див. «Де черги чекають») |
| Копія бекапу поза сервером витече разом з усіма даними | Шифрувати публічним ключем ([#330](https://github.com/Bohdan778/taskflow/issues/330), у [#245](https://github.com/Bohdan778/taskflow/issues/245)) |

## Відкриті питання (потрібне рішення власника)

1. ~~UUID чи integer для первинних ключів нових таблиць.~~ Вирішено: integer, як у наявних моделях.
2. ~~Правило перенесення `due_date` → `due_at`.~~ Вирішено в [#6](https://github.com/Bohdan778/taskflow/issues/6).
3. Який AI-провайдер першим для BYOK ([#33](https://github.com/Bohdan778/taskflow/issues/33)).
4. ~~Worker: ARQ чи Celery ([#29](https://github.com/Bohdan778/taskflow/issues/29)).~~ Вирішено: Celery.
5. Скільки часу на тиждень доступно — від цього залежать оцінки (вони орієнтовні).
6. ~~Оформлення бота в [#200](https://github.com/Bohdan778/taskflow/issues/200): варіант A чи B і мова відповідей.~~ Вирішено 13.12: варіант A (групи, два рядки на задачу) і англійська; українська чи за `language_code` — разом з перекладом сайту.
7. ~~Переробка трекера звичок: створити для неї issue і поставити в чергу.~~ Вирішено: [#263](https://github.com/Bohdan778/taskflow/issues/263), план у [docs/superpowers/plans/2026-12-13-habits-rework.md](docs/superpowers/plans/2026-12-13-habits-rework.md). На етап 1 чекає [#201](https://github.com/Bohdan778/taskflow/issues/201).
8. Canvas (Етап 3) раніше за AI (Етап 5)? У плані так, бо Canvas не чекає на AI; якщо AI важливіший, етапи міняються місцями.
9. ~~Canvas: п'ять відкритих питань у [#212](https://github.com/Bohdan778/taskflow/issues/212).~~ Вирішено 20.12: назва Canvas; без експорту PNG, мітки «на інших полотнах» і шаблонів у першій версії; «Convert to task» у секції проєкту ставить цей проєкт (розд. 12 [спеки](docs/canvas/spec.md)).

## Зроблені кроки 0–6

<details>
<summary>Історія: що і в якому порядку зроблено</summary>

### Крок 0. Середовище
- [x] venv і залежності (`requirements.txt`)
- [x] Специфікація розібрана, issues створені
- [x] PostgreSQL, БД `taskflow`, `.env`, `alembic upgrade head`, проєкт запускається
- [x] Початковий дамп БД для перевірки міграцій на даних у [#2](https://github.com/Bohdan778/taskflow/issues/2)

### Крок 1. Фундамент backend (Phase 1)

| # | Задача | Чому саме тут |
|---|---|---|
| 1 | [#1](https://github.com/Bohdan778/taskflow/issues/1) Конфігурація, `.env.example` | Усе інше залежить від стабільного запуску |
| 2 | [#3](https://github.com/Bohdan778/taskflow/issues/3) Тестова інфраструктура | Страховка для всіх подальших змін |
| 3 | [#2](https://github.com/Bohdan778/taskflow/issues/2) Ревізія міграцій | Перевірити ланцюжок на чистій БД і на БД з даними до нових міграцій |
| 4 | [#12](https://github.com/Bohdan778/taskflow/issues/12) CI | Одразу, поки тести малі; кожен PR перевіряється автоматично |
| 5 | [#4](https://github.com/Bohdan778/taskflow/issues/4) `/api/v1`, `/users/me`, формат помилок | Зафіксувати контракт до побудови frontend |
| 6 | [#5](https://github.com/Bohdan778/taskflow/issues/5) `status` + `TaskStatusHistory` | Критично для аналітики |
| 7 | [#6](https://github.com/Bohdan778/taskflow/issues/6) Нові поля Task (`due_at`, `position`, …) | В одному ритмі з [#5](https://github.com/Bohdan778/taskflow/issues/5), окремими міграціями |
| 8 | [#7](https://github.com/Bohdan778/taskflow/issues/7) Projects | Залежить від оновленого Task |
| 9 | [#8](https://github.com/Bohdan778/taskflow/issues/8) Фільтри, пагінація, PATCH-семантика | |
| 10 | [#9](https://github.com/Bohdan778/taskflow/issues/9) Зміна статусу та reorder | Залежить від [#5](https://github.com/Bohdan778/taskflow/issues/5), [#6](https://github.com/Bohdan778/taskflow/issues/6) |
| 11 | [#10](https://github.com/Bohdan778/taskflow/issues/10) UserSettings (timezone) | Потрібне для календаря, streaks, аналітики |
| 12 | [#11](https://github.com/Bohdan778/taskflow/issues/11) Тести ізоляції даних | По всіх ресурсах |
| 13 | [#13](https://github.com/Bohdan778/taskflow/issues/13) Рефакторинг у модулі | 13.0 `core/` + CORS для 500 → 13.1 `DELETE /tasks` під `lock_board` → 13.2 auth/users → 13.3 tasks (+ [#78](https://github.com/Bohdan778/taskflow/issues/78), PR [#80](https://github.com/Bohdan778/taskflow/issues/80)) → 13.4 projects (+ [#81](https://github.com/Bohdan778/taskflow/issues/81), PR [#83](https://github.com/Bohdan778/taskflow/issues/83)) → 13.5 schedule (+ [#22](https://github.com/Bohdan778/taskflow/issues/22) і [#81](https://github.com/Bohdan778/taskflow/issues/81), PR [#85](https://github.com/Bohdan778/taskflow/issues/85)) → 13.6 habits (+ [#28](https://github.com/Bohdan778/taskflow/issues/28) і [#81](https://github.com/Bohdan778/taskflow/issues/81), PR [#96](https://github.com/Bohdan778/taskflow/issues/96)) → 13.7 analytics (+ [#26](https://github.com/Bohdan778/taskflow/issues/26) і [#99](https://github.com/Bohdan778/taskflow/issues/99), PR [#101](https://github.com/Bohdan778/taskflow/issues/101)). Бот і AI викликають ті самі services |

### Крок 2. Frontend MVP (Phase 2)
[#14](https://github.com/Bohdan778/taskflow/issues/14) Каркас (PR [#69](https://github.com/Bohdan778/taskflow/issues/69)) → [#15](https://github.com/Bohdan778/taskflow/issues/15) Auth (PR [#74](https://github.com/Bohdan778/taskflow/issues/74)) → [#16](https://github.com/Bohdan778/taskflow/issues/16) Layout (PR [#92](https://github.com/Bohdan778/taskflow/issues/92)) → [#17](https://github.com/Bohdan778/taskflow/issues/17) Kanban і список → [#18](https://github.com/Bohdan778/taskflow/issues/18) Деталі завдання → [#19](https://github.com/Bohdan778/taskflow/issues/19) Projects → [#20](https://github.com/Bohdan778/taskflow/issues/20) Dashboard (агрегуючий `GET /dashboard`) → [#21](https://github.com/Bohdan778/taskflow/issues/21) Habits. Для станів loading/empty/error нові екрани беруть `QueryState`, `LoadingState`, `EmptyState`, `ErrorState` (README, «Layout і стани екранів»).

### Крок 3. Планування та аналітика (Phase 3)
[#22](https://github.com/Bohdan778/taskflow/issues/22) `task_id` і timezone-aware у подіях (PR [#85](https://github.com/Bohdan778/taskflow/issues/85)) → [#23](https://github.com/Bohdan778/taskflow/issues/23) exclusion constraint (PR [#87](https://github.com/Bohdan778/taskflow/issues/87)) → [#24](https://github.com/Bohdan778/taskflow/issues/24) вільні слоти (PR [#88](https://github.com/Bohdan778/taskflow/issues/88)) → [#25](https://github.com/Bohdan778/taskflow/issues/25) Calendar UI (PR [#90](https://github.com/Bohdan778/taskflow/issues/90)); [#26](https://github.com/Bohdan778/taskflow/issues/26) Analytics API (PR [#101](https://github.com/Bohdan778/taskflow/issues/101), `/stats/overview` став `/analytics/overview`) → [#27](https://github.com/Bohdan778/taskflow/issues/27) Analytics UI; [#28](https://github.com/Bohdan778/taskflow/issues/28) timezone-streaks (PR [#96](https://github.com/Bohdan778/taskflow/issues/96)).

**Кінець кроку 3 = MVP** (Додаток A): вхід, проєкти, завдання, Kanban, деталі, календар з конфліктами, базова аналітика. Перед виходом з MVP: пройти всі 10 критеріїв приймання (розд. 16.2 ТЗ) вручну.

### Крок 4. Telegram (Phase 4), базова частина
[#29](https://github.com/Bohdan778/taskflow/issues/29) Redis і worker (Celery, модель `Notification`, доставка з повторами без дублікатів) → [#30](https://github.com/Bohdan778/taskflow/issues/30) прив'язка → [#31](https://github.com/Bohdan778/taskflow/issues/31) команди → [#32](https://github.com/Bohdan778/taskflow/issues/32) нагадування; далі [#169](https://github.com/Bohdan778/taskflow/issues/169) налаштування нагадувань і кодова частина [#175](https://github.com/Bohdan778/taskflow/issues/175) (PR [#196](https://github.com/Bohdan778/taskflow/issues/196)). Бот викликає ті самі services, що й API. Продовження — у черзі Артема вище.

### Крок 6. Google Calendar (Phase 6)
[#38](https://github.com/Bohdan778/taskflow/issues/38) OAuth (README, «Google Calendar») → [#39](https://github.com/Bohdan778/taskflow/issues/39) одностороння синхронізація (оновлення access token і стан `reconnect_required`). Двостороння — поза першим релізом. Публікація OAuth-застосунку — [#206](https://github.com/Bohdan778/taskflow/issues/206), після хосту.

</details>
