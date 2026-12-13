# TaskFlow — план роботи

Джерело: `TaskFlow_Technical_Specification_v1.0.docx`. Задачі: https://github.com/Bohdan778/taskflow/issues (#N нижче — посилання на issues).

## Де ми зараз (13.12.2026)

- **Зроблено:** Phase 1–3 (MVP), базовий Telegram з Phase 4 ([#29](https://github.com/Bohdan778/taskflow/issues/29)–[#32](https://github.com/Bohdan778/taskflow/issues/32), [#169](https://github.com/Bohdan778/taskflow/issues/169), офіційний бот у коді — PR [#196](https://github.com/Bohdan778/taskflow/issues/196)) і Phase 6 Google Calendar ([#38](https://github.com/Bohdan778/taskflow/issues/38), [#39](https://github.com/Bohdan778/taskflow/issues/39)). Історія — у розділі [«Зроблені кроки»](#зроблені-кроки-06) внизу.
- **Відкрито:** 65 issues, відкритих PR немає.
- **Дві черги паралельно:**
  - **Основна черга** (Богдан): виправлення з рев'ю → Phase 7a → Canvas → AI → вхід і акаунт → хост і деплой.
  - **Черга Артема** (Telegram, tsiakartem-sys): [#175](https://github.com/Bohdan778/taskflow/issues/175), [#199](https://github.com/Bohdan778/taskflow/issues/199)–[#204](https://github.com/Bohdan778/taskflow/issues/204).

## Принципи виконання

1. **Не переписувати з нуля.** Розвиваємо наявний FastAPI-backend, рефакторимо поступово.
2. **Тести раніше за зміни схеми.** Спочатку тест, потім міграція, яка чіпає дані.
3. **Міграції тільки staged:** nullable → backfill → NOT NULL. Старі поля видаляємо лише після перенесення даних.
4. **Один PR на одну задачу**, гілка `feature/<номер>-<назва>`, `Closes #N` в описі. Після кожного PR: `alembic upgrade head` на чистій БД, `pytest` і Vitest зелені.
5. **Definition of Done** (Додаток B ТЗ): сценарій → API-контракт і валідація → перевірка власності ресурсу → міграція → тести (успіх і помилки) → loading/empty/error на frontend → OpenAPI → нічого не зламано.
6. **Порядок фаз:** MVP завершено, тож Telegram, AI і Google Calendar вже можна розвивати. Хост і деплой (Phase 7b) — у самому кінці: усе, що можна зробити кодом без сервера, робимо раніше (Phase 7a).
7. **Черги не правлять ті самі файли одночасно.** `app/modules/telegram/` і `app/modules/notifications/channels.py` — у черзі Артема. Якщо задачі основної черги треба їх змінити, домовляємося заздалегідь; [#230](https://github.com/Bohdan778/taskflow/issues/230) (логи) зачіпає `app/bot.py`, [#232](https://github.com/Bohdan778/taskflow/issues/232) і [#234](https://github.com/Bohdan778/taskflow/issues/234) — запуск бота в Docker.

## Дерево задач у порядку виконання

Номер перед задачею — черговість у своїй черзі. «Після» — що має бути змерджено раніше, «блокує» — що чекає на цю задачу.

### Основна черга

- **Етап 1. Виправлення з рев'ю коду 13.12** (усі — частина [#43](https://github.com/Bohdan778/taskflow/issues/43); малі, незалежні від сервера)
  - [ ] **1.** [#252](https://github.com/Bohdan778/taskflow/issues/252) Argon2 у пулі потоків, щоб вхід і реєстрація не блокували event loop. Першим: блокує [#254](https://github.com/Bohdan778/taskflow/issues/254) і [#237](https://github.com/Bohdan778/taskflow/issues/237), які рахують хеш тим самим шляхом
  - [ ] **2.** [#254](https://github.com/Bohdan778/taskflow/issues/254) Однаковий час відповіді входу для відомого й невідомого email. Після [#252](https://github.com/Bohdan778/taskflow/issues/252); доповнює [#236](https://github.com/Bohdan778/taskflow/issues/236)
  - [ ] **3.** [#251](https://github.com/Bohdan778/taskflow/issues/251) Email без урахування регістру. Міграція з унікальним індексом на `lower(email)`, перед нею перевірка дублікатів
  - [ ] **4.** [#253](https://github.com/Bohdan778/taskflow/issues/253) Обмеження довжини описів задач, звичок і подій. Блокує [#203](https://github.com/Bohdan778/taskflow/issues/203) (Telegram); ліміт тіла запиту переходить у [#235](https://github.com/Bohdan778/taskflow/issues/235)
- **Етап 2. Phase 7a: код і конфіг без сервера** (мітка `phase-7-production`, зонтики [#40](https://github.com/Bohdan778/taskflow/issues/40)–[#44](https://github.com/Bohdan778/taskflow/issues/44))
  - **2.1 Безпека** ([#43](https://github.com/Bohdan778/taskflow/issues/43))
    - [ ] **5.** [#236](https://github.com/Bohdan778/taskflow/issues/236) Rate limiting: логін, реєстрація, чутливі endpoints. Блокує [#210](https://github.com/Bohdan778/taskflow/issues/210) і [#241](https://github.com/Bohdan778/taskflow/issues/241)
    - [ ] **6.** [#237](https://github.com/Bohdan778/taskflow/issues/237) Зміна пароля і завершення сесій. Після [#252](https://github.com/Bohdan778/taskflow/issues/252); пов'язано з [#207](https://github.com/Bohdan778/taskflow/issues/207), [#208](https://github.com/Bohdan778/taskflow/issues/208)
    - [ ] **7.** [#230](https://github.com/Bohdan778/taskflow/issues/230) Структуровані JSON-логи без секретів ([#41](https://github.com/Bohdan778/taskflow/issues/41), [#43](https://github.com/Bohdan778/taskflow/issues/43))
  - **2.2 Образи, compose, проксі** ([#40](https://github.com/Bohdan778/taskflow/issues/40), [#41](https://github.com/Bohdan778/taskflow/issues/41), [#42](https://github.com/Bohdan778/taskflow/issues/42), [#44](https://github.com/Bohdan778/taskflow/issues/44))
    - [ ] **8.** [#229](https://github.com/Bohdan778/taskflow/issues/229) Health checks `/health` і `/health/ready`. Блокує [#232](https://github.com/Bohdan778/taskflow/issues/232)
    - [ ] **9.** [#231](https://github.com/Bohdan778/taskflow/issues/231) Prod-конфіг і перевірки при старті `ENV=prod`
    - [ ] **10.** [#148](https://github.com/Bohdan778/taskflow/issues/148) Розбиття бандла фронтенду. Перед [#233](https://github.com/Bohdan778/taskflow/issues/233) і Canvas ([#213](https://github.com/Bohdan778/taskflow/issues/213) піде окремим lazy-маршрутом)
    - [ ] **11.** [#233](https://github.com/Bohdan778/taskflow/issues/233) Production-образ frontend. Після [#148](https://github.com/Bohdan778/taskflow/issues/148)
    - [ ] **12.** [#232](https://github.com/Bohdan778/taskflow/issues/232) Production-образ backend (API, worker, bot). Після [#229](https://github.com/Bohdan778/taskflow/issues/229)
    - [ ] **13.** [#234](https://github.com/Bohdan778/taskflow/issues/234) `docker-compose.prod.yml`. Після [#229](https://github.com/Bohdan778/taskflow/issues/229), [#231](https://github.com/Bohdan778/taskflow/issues/231), [#232](https://github.com/Bohdan778/taskflow/issues/232), [#233](https://github.com/Bohdan778/taskflow/issues/233); тут з'являється сервіс `bot`, потрібний для [#175](https://github.com/Bohdan778/taskflow/issues/175)
    - [ ] **14.** [#235](https://github.com/Bohdan778/taskflow/issues/235) Caddy локально. Після [#234](https://github.com/Bohdan778/taskflow/issues/234); разом з лімітом тіла запиту з [#253](https://github.com/Bohdan778/taskflow/issues/253)
    - [ ] **15.** [#238](https://github.com/Bohdan778/taskflow/issues/238) Скрипти бекапу й відновлення. Після [#234](https://github.com/Bohdan778/taskflow/issues/234)
    - [ ] **16.** [#239](https://github.com/Bohdan778/taskflow/issues/239) Збірка образів у GHCR без деплою. Після [#232](https://github.com/Bohdan778/taskflow/issues/232), [#233](https://github.com/Bohdan778/taskflow/issues/233)
    - [ ] **17.** [#240](https://github.com/Bohdan778/taskflow/issues/240) README «Production». Після [#234](https://github.com/Bohdan778/taskflow/issues/234), [#235](https://github.com/Bohdan778/taskflow/issues/235), [#238](https://github.com/Bohdan778/taskflow/issues/238)
  - **2.3 Перевірка**
    - [ ] **18.** [#241](https://github.com/Bohdan778/taskflow/issues/241) Security review перед продом. Останнім у 7a: після [#230](https://github.com/Bohdan778/taskflow/issues/230), [#231](https://github.com/Bohdan778/taskflow/issues/231), [#236](https://github.com/Bohdan778/taskflow/issues/236), [#237](https://github.com/Bohdan778/taskflow/issues/237) і [#251](https://github.com/Bohdan778/taskflow/issues/251)–[#254](https://github.com/Bohdan778/taskflow/issues/254)
- **Етап 3. Canvas (Phase 8, мітка `phase-8-canvas`)** — epic [#212](https://github.com/Bohdan778/taskflow/issues/212), спека [docs/canvas/spec.md](docs/canvas/spec.md), етапи й PR [docs/canvas/plan.md](docs/canvas/plan.md). До старту: відповіді на відкриті питання в [#212](https://github.com/Bohdan778/taskflow/issues/212)
  - [ ] **19.** [#249](https://github.com/Bohdan778/taskflow/issues/249) Видалення задачі в деталях задачі. До [#217](https://github.com/Bohdan778/taskflow/issues/217): A3 розраховує на видалення з деталей
  - **Етап 0**
    - [ ] **20.** [#213](https://github.com/Bohdan778/taskflow/issues/213) Спайк React Flow (без мерджу в main). Паралельно з [#214](https://github.com/Bohdan778/taskflow/issues/214)
    - [ ] **21.** [#214](https://github.com/Bohdan778/taskflow/issues/214) Деталі задачі відкриваються не лише з `/tasks`
  - **Етап A. Полотно задач**
    - [ ] **22.** [#215](https://github.com/Bohdan778/taskflow/issues/215) A1 backend: полотна, картки, пакетний `/changes`. Після [#213](https://github.com/Bohdan778/taskflow/issues/213), [#214](https://github.com/Bohdan778/taskflow/issues/214)
    - [ ] **23.** [#216](https://github.com/Bohdan778/taskflow/issues/216) A2 список полотен. Після [#215](https://github.com/Bohdan778/taskflow/issues/215)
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
- **Етап 4. AI Assistant (Phase 5, мітка `phase-5-ai`)** — до старту: вибрати першого провайдера для BYOK (відкрите питання 3)
  - [ ] **36.** [#33](https://github.com/Bohdan778/taskflow/issues/33) Інтерфейс AIProvider, BYOK, шифрування ключів
  - [ ] **37.** [#34](https://github.com/Bohdan778/taskflow/issues/34) Read-tools (задачі, проєкти, календар, вільний час, аналітика). Після [#33](https://github.com/Bohdan778/taskflow/issues/33)
  - [ ] **38.** [#35](https://github.com/Bohdan778/taskflow/issues/35) Pending actions і підтвердження. Після [#34](https://github.com/Bohdan778/taskflow/issues/34)
  - [ ] **39.** [#36](https://github.com/Bohdan778/taskflow/issues/36) Чат `POST /api/v1/ai/chat` і UI `/assistant`. Після [#35](https://github.com/Bohdan778/taskflow/issues/35)
  - [ ] **40.** [#37](https://github.com/Bohdan778/taskflow/issues/37) Usage log, ліміти запитів і витрат. Після [#36](https://github.com/Bohdan778/taskflow/issues/36); ліміти — на тому ж механізмі, що [#236](https://github.com/Bohdan778/taskflow/issues/236)
- **Етап 5. Вхід і акаунт** (без мітки фази)
  - [ ] **41.** [#207](https://github.com/Bohdan778/taskflow/issues/207) Складність пароля, злиті паролі, повтор пароля. Пов'язано з [#237](https://github.com/Bohdan778/taskflow/issues/237)
  - [ ] **42.** [#208](https://github.com/Bohdan778/taskflow/issues/208) Листи: підтвердження пошти, «Забули пароль?». Після [#207](https://github.com/Bohdan778/taskflow/issues/207) і [#251](https://github.com/Bohdan778/taskflow/issues/251); локально Mailpit, для production потрібен домен ([#244](https://github.com/Bohdan778/taskflow/issues/244))
  - [ ] **43.** [#210](https://github.com/Bohdan778/taskflow/issues/210) 2FA (TOTP, резервні коди, підтвердження через Telegram). Після [#208](https://github.com/Bohdan778/taskflow/issues/208) і [#236](https://github.com/Bohdan778/taskflow/issues/236); частину з Telegram узгодити з Артемом
  - [ ] **44.** [#209](https://github.com/Bohdan778/taskflow/issues/209) «Увійти через Google». Після [#208](https://github.com/Bohdan778/taskflow/issues/208); для всіх користувачів — після [#206](https://github.com/Bohdan778/taskflow/issues/206)
  - [ ] **45.** [#211](https://github.com/Bohdan778/taskflow/issues/211) Passkeys. Після [#210](https://github.com/Bohdan778/taskflow/issues/210) і HTTPS ([#244](https://github.com/Bohdan778/taskflow/issues/244))
- **Етап 6. Phase 7b: хост і деплой** (мітка `phase-7b-host-deploy`) — у самому кінці, коли будемо готові деплоїти
  - [ ] **46.** [#242](https://github.com/Bohdan778/taskflow/issues/242) Сервер Hetzner, SSH, firewall, домен, Docker. Після [#234](https://github.com/Bohdan778/taskflow/issues/234)
  - [ ] **47.** [#243](https://github.com/Bohdan778/taskflow/issues/243) Перший деплой prod-compose і перевірка даних БД. Після [#242](https://github.com/Bohdan778/taskflow/issues/242), [#234](https://github.com/Bohdan778/taskflow/issues/234), [#231](https://github.com/Bohdan778/taskflow/issues/231)
  - [ ] **48.** [#244](https://github.com/Bohdan778/taskflow/issues/244) HTTPS на домені через Caddy. Після [#235](https://github.com/Bohdan778/taskflow/issues/235), [#243](https://github.com/Bohdan778/taskflow/issues/243). Розблоковує [#175](https://github.com/Bohdan778/taskflow/issues/175), [#204](https://github.com/Bohdan778/taskflow/issues/204), [#211](https://github.com/Bohdan778/taskflow/issues/211)
  - [ ] **49.** [#245](https://github.com/Bohdan778/taskflow/issues/245) Бекапи на сервері, копія поза сервером. Після [#238](https://github.com/Bohdan778/taskflow/issues/238), [#243](https://github.com/Bohdan778/taskflow/issues/243)
  - [ ] **50.** [#246](https://github.com/Bohdan778/taskflow/issues/246) CD: автодеплой після CI. Після [#239](https://github.com/Bohdan778/taskflow/issues/239), [#243](https://github.com/Bohdan778/taskflow/issues/243)
  - [ ] **51.** [#247](https://github.com/Bohdan778/taskflow/issues/247) Фінальна перевірка продакшну. Після [#241](https://github.com/Bohdan778/taskflow/issues/241), [#244](https://github.com/Bohdan778/taskflow/issues/244), [#245](https://github.com/Bohdan778/taskflow/issues/245), [#246](https://github.com/Bohdan778/taskflow/issues/246)
  - [ ] **52.** [#206](https://github.com/Bohdan778/taskflow/issues/206) Google OAuth In production. Після [#247](https://github.com/Bohdan778/taskflow/issues/247); розблоковує [#209](https://github.com/Bohdan778/taskflow/issues/209) для всіх
  - Зонтики закриваються, коли закриті всі підзадачі з обох частин Phase 7: [#40](https://github.com/Bohdan778/taskflow/issues/40) Docker, [#41](https://github.com/Bohdan778/taskflow/issues/41) Proxy/HTTPS/health, [#42](https://github.com/Bohdan778/taskflow/issues/42) Бекапи, [#43](https://github.com/Bohdan778/taskflow/issues/43) Security hardening (зараз також [#251](https://github.com/Bohdan778/taskflow/issues/251)–[#254](https://github.com/Bohdan778/taskflow/issues/254)), [#44](https://github.com/Bohdan778/taskflow/issues/44) CI/CD

### Черга Артема: Telegram (Phase 4, мітка `phase-4-telegram`)

Аналіз і план фішок — [#199](https://github.com/Bohdan778/taskflow/issues/199). Базовий бот готовий ([#29](https://github.com/Bohdan778/taskflow/issues/29)–[#32](https://github.com/Bohdan778/taskflow/issues/32), [#169](https://github.com/Bohdan778/taskflow/issues/169)), відкритих PR і гілок по Telegram станом на 13.12 немає. [#200](https://github.com/Bohdan778/taskflow/issues/200)–[#203](https://github.com/Bohdan778/taskflow/issues/203) правлять ті самі файли (`app/modules/telegram/bot.py`, `app/modules/notifications/channels.py`), тож ідуть строго по одній.

- [ ] **T1.** [#200](https://github.com/Bohdan778/taskflow/issues/200) Оформлення повідомлень (HTML, групи, кнопки з назвами, оновлення на місці). Першим: на ньому стоять [#201](https://github.com/Bohdan778/taskflow/issues/201)–[#204](https://github.com/Bohdan778/taskflow/issues/204). Варіант A, англійська (відкрите питання 6 вирішено)
- [ ] **T2.** [#202](https://github.com/Bohdan778/taskflow/issues/202) Кнопки «Done» і «відкласти» на нагадуваннях. Після [#200](https://github.com/Bohdan778/taskflow/issues/200)
- [ ] **T3.** [#203](https://github.com/Bohdan778/taskflow/issues/203) Швидке додавання звичайним чи пересланим повідомленням. Після [#200](https://github.com/Bohdan778/taskflow/issues/200) і [#253](https://github.com/Bohdan778/taskflow/issues/253): бот створює задачу через `task_service.create_task` напряму, оминаючи схеми API, тож опис з пересланого повідомлення обрізати до того самого ліміту
- [ ] **T4.** [#201](https://github.com/Bohdan778/taskflow/issues/201) Звички в боті. Після [#200](https://github.com/Bohdan778/taskflow/issues/200) і етапу 1 переробки трекера звичок [#263](https://github.com/Bohdan778/taskflow/issues/263) (частота, серії за частотою, дані «на сьогодні»): бот бере ті самі функції сервісу, що й вкладка Today
- [ ] **T5.** [#204](https://github.com/Bohdan778/taskflow/issues/204) Mini App. Після [#200](https://github.com/Bohdan778/taskflow/issues/200) і HTTPS на сервері ([#244](https://github.com/Bohdan778/taskflow/issues/244))
- [ ] **T6.** [#175](https://github.com/Bohdan778/taskflow/issues/175) Офіційний бот. Код зроблено (PR [#196](https://github.com/Bohdan778/taskflow/issues/196)). Лишилось: бот у `@BotFather` і токени (ручні кроки), постійна робота — сервіс `bot` у [#234](https://github.com/Bohdan778/taskflow/issues/234), перевірка і закриття після [#243](https://github.com/Bohdan778/taskflow/issues/243) і [#244](https://github.com/Bohdan778/taskflow/issues/244)
- [#199](https://github.com/Bohdan778/taskflow/issues/199) закривається, коли закриті [#200](https://github.com/Bohdan778/taskflow/issues/200)–[#204](https://github.com/Bohdan778/taskflow/issues/204)

### Де черги чекають одна на одну

| Що | Чекає на | Чому |
|---|---|---|
| [#203](https://github.com/Bohdan778/taskflow/issues/203) (Артем) | [#253](https://github.com/Bohdan778/taskflow/issues/253) (основна) | Ліміт довжини опису має діяти і в боті |
| [#175](https://github.com/Bohdan778/taskflow/issues/175) (Артем) | [#234](https://github.com/Bohdan778/taskflow/issues/234), [#243](https://github.com/Bohdan778/taskflow/issues/243), [#244](https://github.com/Bohdan778/taskflow/issues/244) (основна) | Постійна робота бота потребує prod-compose і сервера |
| [#204](https://github.com/Bohdan778/taskflow/issues/204) (Артем) | [#244](https://github.com/Bohdan778/taskflow/issues/244) (основна) | Mini App працює лише за HTTPS |
| [#210](https://github.com/Bohdan778/taskflow/issues/210) (основна) | — | Використовує прив'язку Telegram ([#30](https://github.com/Bohdan778/taskflow/issues/30), готова); підтвердження через бота узгодити з Артемом |
| [#230](https://github.com/Bohdan778/taskflow/issues/230), [#232](https://github.com/Bohdan778/taskflow/issues/232), [#234](https://github.com/Bohdan778/taskflow/issues/234) (основна) | — | Зачіпають запуск бота (`app/bot.py`, Docker); попередити Артема перед PR |

Якщо бота й Mini App треба відкрити людям раніше, Етап 6 (хост) можна підняти одразу після Етапу 2: усе для нього вже буде готово.

## Граф залежностей (що лишилось)

```
#252 ─► #254, #237
#253 ─► #203 (Telegram), #235
#229 ─► #232
#148 ─► #233, #213
#229, #231, #232, #233 ─► #234 ─► #235, #238 ─► #240
#232, #233 ─► #239
#230, #231, #236, #237, #251–#254 ─► #241
#249 ─► #217
#213, #214 ─► #215 ─► #216 ─► #217 ─┬─► #218 ─► #219
                                    ├─► #220, #221
                                    └─► #222 ─► #223, #224
#218, #219, #221, #222, #223, #224 ─► #225 ─► #226, #227 ─► #228
#33 ─► #34 ─► #35 ─► #36 ─► #37
#207 ─► #208 ─► #209, #210 ─► #211
#236 ─► #210
#234 ─► #242 ─► #243 ─► #244 ─► #245, #246 ─► #247 ─► #206 ─► #209 (для всіх)
#241 ─► #247
#244 ─► #175, #204, #211
#200 ─► #202, #203, #201, #204   (Telegram)
#263 (етап 1) ─► #201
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
| Міграція `lower(email)` падає на дублікатах ([#251](https://github.com/Bohdan778/taskflow/issues/251)) | Спершу запит на дублікати, рішення, що з ними робити, лише потім індекс |
| Telegram-фішки без сервера ніхто, крім розробника, не бачить | Тримати 7b готовим до запуску відразу після 7a (див. «Де черги чекають») |

## Відкриті питання (потрібне рішення власника)

1. ~~UUID чи integer для первинних ключів нових таблиць.~~ Вирішено: integer, як у наявних моделях.
2. ~~Правило перенесення `due_date` → `due_at`.~~ Вирішено в [#6](https://github.com/Bohdan778/taskflow/issues/6).
3. Який AI-провайдер першим для BYOK ([#33](https://github.com/Bohdan778/taskflow/issues/33)).
4. ~~Worker: ARQ чи Celery ([#29](https://github.com/Bohdan778/taskflow/issues/29)).~~ Вирішено: Celery.
5. Скільки часу на тиждень доступно — від цього залежать оцінки (вони орієнтовні).
6. ~~Оформлення бота в [#200](https://github.com/Bohdan778/taskflow/issues/200): варіант A чи B і мова відповідей.~~ Вирішено 13.12: варіант A (групи, два рядки на задачу) і англійська; українська чи за `language_code` — разом з перекладом сайту.
7. ~~Переробка трекера звичок: створити для неї issue і поставити в чергу.~~ Вирішено: [#263](https://github.com/Bohdan778/taskflow/issues/263), план у [docs/superpowers/plans/2026-12-13-habits-rework.md](docs/superpowers/plans/2026-12-13-habits-rework.md). На етап 1 чекає [#201](https://github.com/Bohdan778/taskflow/issues/201).
8. Canvas (Етап 3) раніше за AI (Етап 4)? У плані так, бо Canvas не чекає на AI; якщо AI важливіший, етапи міняються місцями.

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
