# AsBoljam — журнал прогресса

## 06.12.2026 — результат общей серверной регрессии после ручной закупки

**TESTED.** `python -X utf8 -m unittest discover -s tests -p test_*.py -v`: **1317 tests**, 1634.720 s; **1314 PASS**, **1 FAIL**, **2 SKIP**. Единственный отказ test_openapi_contract_matches возник в начале прогона, когда файл OpenAPI ещё не включал три новых пути manual basis. После генерации актуального контракта `PYTHONPATH=tests python -X utf8 -m unittest test_api.ApiTests.test_openapi_contract_matches -v` — **1/1 PASS**, 5.763 s. Полный набор повторно не запускался. Поздние binding/HTTP guards и новые history маршруты проверены отдельно, а не приписаны этому набору.

**DONE.** Сохранён честный результат, исходные timestamps/digest/counts, конкретный failure и follow-up: artifacts/verification/manual-purchase-backend-regression-20261206.json. Исправлена только метка HEAD в метаданных runner: первоначально он считывал hash в конце; фактический старт был fd1ced9 с незакоммиченными изменениями, completion hash сохранён отдельно. Рабочее дерево менялось во время длинного прогона; это не blanket final-commit PASS.

**NOT TESTED.** Две системные проверки требуют Linux/POSIX и пропущены на Windows; PostgreSQL/облако/физическое устройство не проверялись. **IN PROGRESS.** Удобство повторения меню и пересчёта, новые точечные проверки. **BLOCKED:** нет.

## 06.12.2026 — найти сохранённое меню, открыть прежнюю закупку, распечатать порции

**DONE.** Два read-only API: история ручных меню по дате и activity выбранного основания. Scoped keyset cursors, ограничения количества/байтов, полная проверка sealed menu/source до имени, grouped Job/Audit/Plan evidence без Job.snapshot и N+1. Повреждение или неполная страница остаются partial/unknown. UI находит сохранённое меню из другой вкладки; прошлый расчёт открывается без нового POST, другой вариант требует явного выбора и предзапроса activity. Неопределённый прежний save/run допускает same-key recovery. Не заявлена уникальность разных одновременных команд. Исторический REAL день доступен для чтения, аналитик не получает форму записи.

**DONE.** Полный лист ручных порций для повара из saved basis и результата закупки: все блюда, коды, нули, версии рецептов, автор/время/часовой пояс, дата/филиал/source и заметное архивное/изменённое основание. Immutable scoped print-slot, повтор после отсутствующего afterprint, блок при pending decision, сброс при смене области. Печать не подтверждает приготовление/закупку/списание.

**TESTED.** `PYTHONPATH=tests python -X utf8 -m unittest test_manual_procurement_history test_ui_copy -q` — **9/9**, 26.339 s. Chrome manual_procurement — **11/11** в двух наборах 9+2 (48.4+32.0 s); финальная проверка read-scope1/1 (13.1 s) перекрывается, не добавляется к уникальному числу. `npm run build` PASS, Vite11.88 s, advisory chunk>500kB; final tsc PASS. Production-web Chrome/API/worker/SQLite: `python -X utf8 scripts/verify_pilot_browser.py --suite pilot --case manual_procurement --channel chrome --production-web --report .cache/manual-history-live-dec06.json` — **1/1**, 49.67 s; новая вкладка нашла и открыла прежний approved v2/100₸, без POST, один Plan в БД. Печать Chrome **3/3**, 39.6 s; настоящий A4 PDF содержит1000 блюд по порядку на54 страницах, все шапки/номера проверены, первый и последний листы просмотрены. OpenAPI/contracts обновлены. Sanitized evidence: artifacts/verification/manual-menu-history-print-20261206.json.

**NOT TESTED.** PostgreSQL, физические принтер/телефон, облако и предприятие. **IN PROGRESS.** Общая серверная регрессия выполняется отдельно; повторение меню на новый день и подготовка нового пересчёта. **BLOCKED:** нет.

## 06.12.2026 — закупка с первого дня прямо с экрана «Сегодня»

**DONE.** В стартовых действиях реального филиала добавлена «Закупка по своим порциям». Кнопка открывает отдельный ручной сценарий с выбранным филиалом, без импорта продаж, сохранения меню или запуска расчёта. Рядом показаны необходимые рецепты, пересчёт, предложения и бюджет; явное утверждение остаётся у человека. Неподтверждённые дата/источник блокируют кнопку. Четыре прежних и новых действия размещаются сеткой 2×2, на телефоне — одной колонкой.

**TESTED.** `node node_modules/@playwright/test/cli.js test -c .cache/shift-demand-playwright-dec05.cjs first_week.spec.ts` — **17/17 PASS**, 1.2 min: новый переход без POST, неизвестный источник, роли, смена филиала, прежний forecast flow и казахский экран390px. `npx.cmd tsc --noEmit` PASS. `python scripts/generate_contracts.py` PASS; в commit включён только соответствующий CSS hash.

**NOT TESTED.** Облачный сервер/предприятие/физический телефон этим изменением не проверялись. Browser API здесь подменён. **IN PROGRESS.** История меню, печать и полная серверная регрессия. **BLOCKED:** нет.

## 2026-12-06 · Понятный пустой пересчёт склада

**DONE.** Отдельно показаны отсутствие даты пересчёта, подтверждённо пустая дата, пустая следующая страница и неподтверждённый ответ. Unknown не выдаётся за0, бланк/пустой pagination/generic CSV совет скрыты. Role-aware ввод количества один раз в нужном месте, analyst не получает недоступной mutation CTA. Scoped GET не маркирует поздний ответ старой датой/филиалом/источником. Count-day передаётся только из проверенного inventory-return своего филиала; обычная форма остаётся на business_date.

**TESTED.** `node node_modules/typescript/bin/tsc --noEmit` — PASS. Chromium inventory-empty вместе с существующими stock/first-week cases —13/13,45.0s (.cache/inventory-empty-final-dec06.log); после финального guard inventory_empty.spec.ts —4/4,32.2s (.cache/inventory-empty-scope-dec06.log). RUmanager, KKwarehouse, analyst0, source/branch/day/response-error/page guards, отсутствие POST от просмотра/открытия формы. Screenshot390 .cache/inventory-empty-390-dec06.png просмотрен агентом и root, дата/объяснение/CTA помещаются. `git diff --check` и staged scan выполнены перед commit.

**NOT TESTED.** Новый empty-view проверен с browser mocks, не на облаке/предприятии. UI не изменяет операционные API. **IN PROGRESS.** История сохранённых порций и общий backend regression. **BLOCKED:** нет.

## 2026-12-06 · Закупка по ручным порциям без истории продаж

**DONE.** Immutable ManualProcurementBasis, preview→save→budget→queue→human approval→supplier document→partial receipt. Никаких фиктивных Forecast/ProductionPlan/working selection. Миграция0028 сохраняет исторические планы и receipt/expectation связи; forecast XOR manual, composite org/branch FK. Только текущий рабочий день REAL либо fixed SYNTHETIC, point, active dated recipes. Точный gross совпадает с preview (один ceil1e-9 после суммирования); legacy arithmetic/hash сохранены. Unknown inventory не равен0; упаковки/бюджет/приёмная вместимость проверяются общим ядром. Queue/worker claim+finish повторно связывают sealed basis, source, actor, row lineage, recipes, stock/reconciliation. Общий tagged guard для detail/approval/export закрывает missing/mixed/wrong-branch evidence. Повтор queued command не создаёт новый Job/Audit/telemetry; новый запуск/утверждение требует актуальных данных/даты. Public schemas не раскрывают private source.

**DONE UX.** Отдельный ручной режим «Закупки», общий редактор порций, review/save, восстановление scoped basis URL, exact budget, same-key recovery, timeout30s/408/425/429/retryable409/session guards, явные источник/автор/дата. История различает основания; manual не ведёт на /forecasts/null. BudgetRecovery открывает тот же basis с предложенной суммой без автоматического запуска. Дефицит подтверждает человек. Lead-time report поддерживает manual; kitchen-capacity unavailable, поскольку резервные минимумы в независимом manual source не заданы.

**TESTED.** `python -X utf8 scripts/verify_pilot_browser.py --suite pilot --case manual_procurement --channel chrome --production-web --report .cache/manual-procurement-live-dec06-v2.json` — 1/1,108.05s,0skips: реальный Chrome/production web/API/worker/SQLite,0sales/Forecast/StockLedger →4порции→1kg→2×0.5kg→100₸, reason+approval+CSVv2+reopen. Первая попытка остановилась на контрольном GET ledger без обязательной opening_date, исправлен fixture. Итоговый `npm.cmd run build` — PASS,Vite10.26s; advisory chunk551.24kB/gzip164.13kB. `node node_modules/@playwright/test/cli.js test -c .cache/stock-count-sheet-dec06.config.ts manual_procurement.spec.ts budget_recovery.spec.ts` —12/12,58.9s; дополнительная budgetCTA проверена mock+build после live. Earlier first-week/approval/production UI regression36/36,1.9min.

**TESTED API/worker.** `PYTHONPATH=tests python -X utf8 -m unittest -v test_manual_procurement_http` —10/10 после финального общего binding guard (.cache/manual-procurement-http-dec06-final-scope.log); включая partialreceipt0.5kg, unchanged supplierCSV, duplicatequeue, stale/zero recipe, roles/CSRF/native, полночь, corrupted evidence. Ранние failures этого набора были ошибками fixture (активация в ту же дату, путь и query capacity), исправлены. Worker+engine+stock+production+security+process targeted56/56,34.466s; включая7manual cases и настоящий calculation subprocess. Независимое сравнение5legacy engine scenarios с fd1ced9 сохранило semantic input_hash/quantities/cost/shortage/lead-time. Production/lead/capacity HTTP28/28,22.152s. Migration regression108/108; последующий combined manual/migration/http/worker/lineage/copy36/36. Пересекающиеся наборы не складываются в уникальное число тестов. OpenAPI132paths and design contracts regenerated, staged scan clean.

**IN PROGRESS.** Общая серверная регрессия после изменения ядра/миграции выполняется отдельно; этот commit не объявляет её успешной. Последние presentation/binding guards дополнительно проверены целевым HTTPнабором. **NOT TESTED.** PostgreSQL migration на реальном PostgreSQL, облачный сервер, нативное устройство, данные/эффект предприятия. Будущая дата и автоматическая очередь кухни не входят в этот срез. **BLOCKED:** нет.

## 2026-12-06 · Сырьё по своим порциям с первого дня

**DONE.** На Сегодня доступна свёрнутая форма для REAL admin/manager, независимо от истории. Полный каталог загружается при открытии; перед read-only POST /stock/recipe-requirements сверяются source/business_date/settings. Результат проверяет контекст, порции, действующие версии рецептов, единицы и полноту ингредиентов, показывает валовую потребность и потери обработки отдельно от закупки. Смена порций/филиала/сессии отменяет прежний ответ. Журнал и прогноз не требуются.

**TESTED.** `node node_modules/typescript/bin/tsc --noEmit` — PASS. `python -X utf8 -m unittest discover -s tests -p test_first_shift_recipe_requirements.py -v` — 2/2,2.616s (.cache/firstshift-ingredients-http.log): настоящий HTTP/SQLite, искусственный REAL/TEST без sales/Forecast/Plan/StockLedger/среза, два блюда с frozen yields дали2.8kg+0.25L; будущая рецептура/дата/чужой филиал отклонены, counters записей прежние. `node node_modules/@playwright/test/cli.js test -c .cache/stock-count-sheet-dec06.config.ts first_week.spec.ts` — 16/16,45.8s (.cache/firstshift-ingredients-chrome.log), включая4новых сценария, KKmobile, source/branch/edit/late-response; APIответы браузера подменены. `python scripts/generate_contracts.py` — PASS.

**NOT TESTED.** Полный browser→реальный API для новой формы отдельно не запускался; HTTP и браузерные сценарии проверены раздельно. Облако/предприятие не проверены. **IN PROGRESS:** полноценная закупка по ручной основе. **BLOCKED:** нет.

## 2026-12-06 · Контакты поставщика по филиалу

**DONE.** Миграция0027 создаёт пустую отдельную таблицу контактов. Карточка доступна до первой закупки, в утверждённом заказе и приёмке. GET admin/manager, PUT admin, scoped web Origin/CSRF, basis/version/CAS/idempotency; смена привязки скрывает старые значения, очистка хранит версию. Аудит/квитанция не содержат PII; значения validation errors скрыты. После неясного сохранения повторяется та же команда, в том числе после408/425/429 и временного409. Текст/CSV/версия заявки не меняются, внешней отправки нет. OpenAPI129paths, design contracts regenerated.

**TESTED.** Python supplier contacts + migration + UI-copy — 10/10 PASS. Chromium contact+order expectations+order message — 22/22 PASS (.cache/supplier-contact-fixture-dec06-r2/.last-run.json). `python scripts/verify_pilot_browser.py --suite operations --case supplier_order --channel chrome --report .cache/supplier-contact-order-live-dec06-r2.json` — 1/1 PASS,135.02s,0skips, реальный изолированный API/worker/SQLite: admin сохраняет, manager читает/выделяет почту, warehouse и analyst403; прежние text/CSV совпадают побайтово, контакт виден в приёмке. Первая live-попытка остановилась на неоднозначном locator copy/field; locator уточнён и сценарий повторён. `node node_modules/typescript/bin/tsc --noEmit` — PASS. `git diff --check` — PASS.

**NOT TESTED.** PostgreSQL/облако/нативное устройство/контакты предприятия. **IN PROGRESS:** ручная основа закупки для новой точки. **BLOCKED:** нет.

## 2026-12-06 · Устойчивые строки складского среза

**DONE.** shared.Table использует составной естественный ключ [branch,ingredient,lot,date] для партий без id; настоящий document.id сохраняет приоритет. Партии разных ингредиентов с одним lot_id больше не получают один React key. В отдельном DOM-воспроизведении прежний код оставлял удалённую строку и её активную ссылку; ошибочное сохранение складских данных не наблюдалось.

**TESTED.** `node node_modules/@playwright/test/cli.js test --config .cache/pick-round-dec05.cjs tests/e2e/stock_table_keys.spec.ts tests/e2e/stock_shelf_scope.spec.ts` — 5/5 Chrome,19.0s. Обычный inventory показывает верные ссылки/количества без duplicate-key warning; harness настоящего shared.Table убирает удалённую строку после перестановки. `node node_modules/typescript/bin/tsc --noEmit` — PASS. Исходные строки дополнительно получены из временного FastAPI/SQLite, доказательство .cache/stock-table-key-dec06/rerender-finding.json.

**NOT TESTED.** Облачный сервер/предприятие в этом исправлении. **IN PROGRESS:** остальные улучшения до дедлайна. **BLOCKED:** нет.

## 2026-12-06 · Полное меню в фильтре продаж

**DONE.** Поиск по имени/точному строковому ID среди всего меню; 200 строк на страницу, максимум10000, до100 вариантов выбора. Выбранный код остаётся при поиске/сбое/потере сети; сам ввод поиска не меняет график, запрос продаж и CSV. Полные названия используются в SalesHistory и строках. Дубликаты, неполная пагинация, изменившийся total/origin/source не показываются как полный каталог; late response закрыт scope/session guard. REAL settings сверяется после последней страницы, атомарность между страницами не заявляется.

**TESTED.** `node node_modules/typescript/bin/tsc --noEmit` — PASS. `node node_modules/@playwright/test/cli.js test tests/e2e/sales_design.spec.ts tests/e2e/sales_meal_filter.spec.ts --config .cache/stock-count-sheet-dec06.config.ts` — 11/11,30.9s (лог .cache/sales-meal-catalog-mocks-dec06.log). Дополнительный прогон all menu pages с viewport390 и геометрией контролов через .cache/shift-demand-playwright-dec05.cjs — 1/1 PASS,9.5s. Первая попытка дополнительного прогона через config без webServer получила ERR_CONNECTION_REFUSED: временный Vite уже был остановлен; для повторной проверки использован config с управляемым Vite.

**NOT TESTED.** Новый полный каталог не проверялся на облаке/на данных предприятия; браузерные ответы API в этих тестах подменены. **IN PROGRESS:** остальные локальные улучшения до пользовательского дедлайна. **BLOCKED:** нет.

## 2026-12-06 · честная область складской полки и неизвестный срок

DONE: полка получает total/current cursor/next_cursor и показывает число партий на странице и всего. При неполном/неизвестном наборе пригодное количество и фильтры явно ограничены текущей страницей; сумма одного ингредиента не выдаётся за его полный остаток. Unknown total не превращается в0. Общий календарный lotStatus используется в карточках и таблице, неизвестные/невалидные даты и expired исключены из usable; same-day/+2 допустимы. Исходное количество неизвестных партий, expired/0/null, кг/L остаются различимыми. Смешанный ингредиент находится по каждому присутствующему сроку, смена филиала/даты/страницы сбрасывает фильтр. Обновлён промежуточный FINAL_REPORT с чётким отделением локальной ветки от старой публикации.

TESTED: `node node_modules/typescript/bin/tsc --noEmit` PASS. `node node_modules/@playwright/test/cli.js test tests/e2e/stock_shelf_scope.spec.ts tests/e2e/stock_count_sheet.spec.ts --config .cache/stock-count-sheet-dec06.config.ts` — 6/6, 27.2 s, лог .cache/stock-shelf-scope-dec06.log. Проверены 50/52 и 2/52 партии, ингредиент на нескольких страницах, отсутствие total, неправильный февраль/пустой срок, точные дроби/экспонента, смена филиала, отсутствие POST и сохранность полного печатного бланка. Contracts regeneration выполнен; артефакты незавершённой карточки контакта оставлены её отдельному commit.

NOT TESTED: физический склад, PostgreSQL и deployment в этом шаге. Пригодность здесь определяется только указанным сроком; фактическое состояние продукта сотрудник проверяет самостоятельно. Это исправление представления, правила закупочного расчёта не менялись.

## 2026-12-06 · полный слепой бланк пересчёта склада

DONE: на складе печатается read-only лист идентификаторов всех известных партий точной даты, независимо от видимой страницы/фильтра полки. Книжных количеств нет в API schema и печатном DOM; фактическая дата осмотра/измерение/примечание пустые. Включены истёкшие и записанные с нулём партии, kg/L отдельно, есть поля для ещё не известных партий и пояснение ограничения исторического среза. Атомарный read snapshot, org/branch/stock web roles; REAL rows/catalog требуют подтверждённое создание/head/source/hash. Cap1000 возвращает весь список или явный отказ, без обрезания. Source/DEMO/TEST/PILOT видны. Shared printSlot, cleanup после afterprint/смены контекста/отмены. Складских записей нет.

TESTED: `PYTHONPATH=tests python -X utf8 -m unittest test_stock_count_sheet test_ui_copy test_stock_count_bridge -v` —13/13,39.089s; `.cache/stock-count-sheet-api-dec06.log`. Дополнительная граница1000/1001 —1/1,1.686s; 1000 строк целиком,1001 явный отказ без items. Тесты включают настоящий import REAL fixture с подтверждённым источником,207 партий, отсутствие количеств, чужой scope/source и конкурентную смену регистрации. TypeScript PASS. OpenAPI добавлен для128 routes, контакты поставщика остаются отдельной незавершённой функцией.

TESTED: `node node_modules/@playwright/test/cli.js test tests/e2e/stock_count_sheet.spec.ts --config .cache/stock-count-sheet-dec06.config.ts` —3/3,9.6s после финального source-label. Проверены205 строк вместо первой страницы, blank fields, исходные коды, отсутствие POST, empty/failure/foreign/incomplete/duplicate/source refusals, KK/смена филиала, скрытие основного UI и повторение table-header в print CSS. Лог .cache/stock-count-sheet-mocks-dec06.log.

NOT TESTED: физический принтер, нативный print-dialog/PDF pagination, PostgreSQL, deployment. Browser print был stubbed; unit/HTTP проверяют настоящий local API, а браузер — mock ответ. Количество известных партий не является гарантией полного физического состава склада.

## 2026-12-06 · исправление ошибочного количества партии без CSV

DONE: CTA партии в полке/таблице и ручная форма inventory_lots correction, только количество существующего exact-date key. Причина, before/after review и commit остаются явными. Роли admin/manager/warehouse; полный набор строк среза проверяется по пагинации/датам/ключам/origin, cap10000/timeout30s и максимум100 видимых вариантов с поиском. Значения decimal exact, кг/литры раздельно, исходные нули кодов сохранены. Повреждённый/чужой preview или receipt, изменённый before, лишнее legacy-поле, пропуск/дубликат блокируют запись. Повтор после потери ответа сверяет тот же receipt; переход в другой филиал не уносит старые значения. Обычный price correction workflow сохранён. Движения, основания и утверждённая история не меняются. До preview сверяются видимые значения; API hash+revision CAS/ABA защищает интервал preview→commit.

TESTED: Chrome stock_count_correction + stock_count_entry + supplier_offer_price — 26/26, 1.9 min; финальные 7/7 correction после дополнительных branch/legacy проверок — 48.2 s. `node node_modules/typescript/bin/tsc --noEmit` PASS. `.cache/stock-count-correction-390-dec06.png` просмотрен: точный ввод, срок и кнопка доступны на390px.

TESTED live: изолированный REAL/TEST local API+Chrome, stock_count_entry 1/1 62.94s (.cache/stock-count-correction-live-dec06.json); stock_count_entry_first_date 1/1 81.34s (.cache/stock-count-correction-first-date-final-dec06.json); `.venv\Scripts\python.exe -X utf8 scripts/verify_pilot_browser.py --suite isolated --case stock_count_entry --production-web --channel chrome --report .cache/stock-count-correction-production-web-dec06.json` — 1/1 51.16s, skipped0. Количество0.123456789kg→0.000000001kg, одна новая ревизия, повтор с тем же ключом без второго изменения; планы/движения/основания/задачи прежние. Первый срез и возврат к его точной дате также проверены.

NOT TESTED: физический телефон, PostgreSQL, deployment. Исходный GET /inventory не является атомарным версионным снимком; не заявлена ABA-защита до формирования preview. Печатный лист пересчёта подготовлен отдельным изменением и в этот commit не входит.

## 2026-12-06 · история предложения поставщика по подтверждённым ревизиям

DONE: read-only price-history API одной пары supplier/ingredient, org/branch/roles/source, повторяемый snapshot, keyset/head cursor. Проверены текущий хеш, цепочка и границы ревизий, автор/причина/источник импорта; история не читает raw rows/summary ImportBatch. REAL legacy без доказательства цены/единицы сообщает unverified; первоначальная дата SYNTHETIC seed не выдумывается. Интерфейс KK/RU открывается без количества либо из строки сравнения, проверяет ответы, показывает автора, причину и время записи, раскрывает длинную причину и возвращает фокус после закрытия. Изменившаяся история требует обновить head. Ни новый заказ, ни приход не создаются. OpenAPI +4 общих локализованных отказа обновлены.

TESTED: `PYTHONPATH=tests python -X utf8 -m unittest test_supplier_offer_history test_supplier_offer_history_http test_ui_copy -v` — 11/11 (6 service, 3 HTTP, 2 copy). В том числе конкурентный подтверждённый commit между чтением цены и head: первый ответ согласованно старый, следующий новый; роли/чужая организация, ABA/цепочка/source/actor, отсутствие raw import payloads и ограниченные keyed SELECT. Chrome comparison+history — 11/11; после общей локализации history 7/7, раскрытие длинной причины/390px — 1/1. TypeScript PASS. OpenAPI проверен на точное равенство app.openapi() (127 paths на момент этой регистрации).

TESTED live: `python scripts/verify_pilot_browser.py --suite pilot --case manual_supplier_entry --channel chrome --report .cache/supplier-offer-price-history-live-dec06-r2.json` — completed, 1/1, skipped0, 56.72 s. Новый L-ингредиент через штатный import даёт две ревизии 980.4→1000.000000001 с автором/причиной/источником; legacy kg без provenance честно скрывает неподтверждённую историю. Склад/планы прежние. Первый запуск остановился на устаревшем тексте теста про срок 0 дней; ожидание приведено к фактическому копирайту, затем весь сценарий прошёл.

NOT TESTED: PostgreSQL, физический телефон, реальный поставщик и облачный deployment. История зарегистрированных предложений не является историей фактических закупочных цен. Полный backend run предыдущего шага выполнялся до регистрации нового маршрута; здесь заявлены отдельные сфокусированные проверки.

## 2026-12-06 · поиск блюда в очереди с сохранением общей картины

DONE: имя и исходный строковый код блюда ищутся совместно со статусом; нормализация NFKC/регистра и отдельных слов не меняет IDs. Общие количества Ожидает/В работе/Готово относятся ко всему проверенному плану. При скрытых неготовых блюдах остаётся предупреждение с числом и возвратом полного списка; прежние отметки других планов не фильтруются. Поиск и сброс запрещены во время незавершённого изменения; новый selection сбрасывает запрос. Серверные команды и фактическое количество приготовленного не изменены.

TESTED: `node node_modules/typescript/bin/tsc --noEmit` — PASS. `node node_modules/@playwright/test/cli.js test --config .cache/shift-demand-playwright-dec05.cjs tests/e2e/cooking_queue.spec.ts` — 13/13 Chrome, 35.8 s (10 существующих и 3 новых сценария). Финальная проверка телефона/KK с точным положением search над навигацией — 1/1, 16.2 s; `.cache/cooking-search-phone-dec06.png` просмотрен. Проверены составной поиск и коды с нулями, отсутствие POST при фильтрации, видимость прежней готовки, запрет скрыть исправляемую строку, reset на другом плане, warehouse read-only. Contracts CSS provenance обновлён.

NOT TESTED: физическое устройство и deployment; поиск не измеряет реальную готовность или число приготовленных порций. Эти факты сотрудник по-прежнему подтверждает отдельно.

## 2026-12-06 · общая серверная регрессия и исправление локализации

TESTED: `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` завершён, 1269 tests / 1492.179 s: 1266 PASS, 1 FAIL, 2 SKIP. Время 01:03:20–01:28:31 UTC+05, wall 1510.722 s, exit 1. Единственная ошибка — отсутствие общего KK/RU error_SUPPLIER_OFFER_PRICE_ONLY. DONE: добавлены оба сообщения и пересозданы copy contracts. После правки `PYTHONPATH=tests python -X utf8 -m unittest -v test_ui_copy` — 2/2 PASS, 0.104 s. Итоги без токенов/сессий сохранены в artifacts/verification/local-backend-regression-20261206.json; полные локальные логи .cache/dec06-backend-regression.log и .cache/dec06-backend-regression-ui-copy.log.

NOT TESTED: полный прогон после правки перевода повторно не выполнялся. Linux process identity и POSIX SIGTERM drain пропущены на Windows. PostgreSQL, облако, physical devices и нагрузка реального предприятия этим прогоном не подтверждены. Новая регистрация supplier price history появится после прогона и проверяется отдельно. BLOCKED: нет внешнего препятствия для продолжения локальных работ.

## 2026-12-06 · явная групповая отметка «Не предлагалось»

DONE: в закрытии смены можно выбрать только пустые блюда, найти по имени/коду, проверить отдельный список и явно изменить локальный черновик. Любые имеющиеся факты, включая нули, false, время и кухонную запись, исключают строку. Смена scope/version/source и изменения выбранных строк блокируют устаревшее подтверждение; скрытые фильтром отметки снимаются. Сохранение и закрытие дня остаются отдельными командами. Исправлен сериализатор draft PUT: частичные time-only/kitchen-only строки сохраняются по белому списку Entry, служебные metadata/reference не отправляются. На 390 px подтверждение доступно над нижней панелью, длинный список прокручивается с клавиатуры.

TESTED: `node node_modules/@playwright/test/cli.js test --config .cache/pick-round-dec05.cjs tests/e2e/day_close_not_offered.spec.ts tests/e2e/day_close_menu.spec.ts` — 11/11, 34.2 s. Повтор финального сценария защиты введённых фактов — 1/1, 18.9 s. TypeScript — PASS. `.venv\Scripts\python.exe -X utf8 scripts/verify_pilot_browser.py --suite pilot --case day_close_menu --channel chrome --report .cache/day-close-group-menu-live-final-dec06.json` — 1/1, 35.24 s: отдельный REAL/TEST кабинет, 101 блюдо, 99 групповых отметок, наблюдаемый ноль и 2 продажи сохранены; закрытие без складских движений. Визуально проверен `.cache/day-absence-review-390-dec06.png`.

NOT TESTED: физический телефон, PostgreSQL и deployment в этом шаге. IN PROGRESS: общая серверная регрессия идёт отдельно; её итог здесь не заявлен. Изменения user-owned материалов не включены.

## Поиск сырья с видимым скрытым дефицитом

**DONE.** Лист отбора ищет ингредиент, партию или блюдо из проверенного recipe evidence. Фильтр оставшихся и локальные отметки сохраняются при поиске; неизвестная рецептура не участвует в поиске по блюду. Число скрытых дефицитных ингредиентов остаётся видно, пустой результат подписан. На телефоне таблица больше не сжимает числа в столбики: минимум ширины, клавиатурная горизонтальная прокрутка, читаемые единицы и выровненные чекбоксы. Печать по-прежнему содержит весь подбор, независимо от поиска.

**TESTED.** kitchen_picklist_round.spec.ts + picklist_meal_uses.spec.ts через .cache/shift-demand-playwright-dec05.cjs — 10/11, 50,9с, найдено реальное сжатие таблицы до326px. После исправления layout поиск и бумажный полный лист — 2/2; geometry ожидал горизонтальный ход от End (неверная клавиша), исправлен на ArrowRight. Финальный geometry после CSS — 1/1, 11,9с. Таким образом все11 сценариев двух файлов плюс полный печатный подбор имеют успешный проход. Перед этим незавершённый JSX пойман tsc и остановлен браузерный запуск; исправлен, tsc PASS. `npm run build` — PASS (1949 modules) до последней CSS-правки, она отдельно проверена геометрией. Осмотрены .cache/dec06-picklist-mobile-before.png и .cache/dec06-picklist-mobile-search.png; последний столбец помещается в viewport после прокрутки, данные не теряются.

**NOT TESTED.** Физический телефон и клавиатура; использован Chrome390px. API/ML не менялись и для этого UI-среза повторно не запускались. **IN PROGRESS.** Групповое явное «Не предлагались», read-only история цен, полная Python regression. **BLOCKED.** Нет.

## Полная стоимость предложений и явное обновление цены

**DONE.** Справочник поставщиков сравнивает заданное количество по всем проверенным предложениям: ceil до целой упаковки, MOQ/max, излишек, дефицит и точная полная стоимость. Только покрывающие количество предложения со сроком0 сортируются по стоимости; это сохранённые условия, а не обещание доставки. Неизвестное не получает цену или рейтинг. Ручное обновление показывает время загрузки, на ошибке прежний результат скрывается. Цена обновляется отдельной admin-формой из конкретной пары, с причиной, before/after проверкой и явным review/commit. Восстановление неопределённой записи сверяет квитанцию, baseline защищает просмотренные условия. Права manager/warehouse не расширены.

**TESTED.** Чистая математика supplier_offer_comparison_math.spec.ts — 4/4; strict TS helper — PASS. Итоговые supplier_offer_comparison.spec.ts через .cache/shift-demand-playwright-dec05.cjs — 4/4, 23,1 с после уточнения текста «срок0». Общий hook manual regression — 2/2. Дополнительная phone/keyboard геометрия — 1/1, 44,5 с; просмотрены .cache/supplier-comparison-390-{controls,amount}.png, длинная сумма читается целиком. `supplier_offer_price.spec.ts manual_supplier_entry.spec.ts` через .cache/receipt-draft-dec05.cjs — 13/13. `npm run build` — PASS, 1949 modules, Vite10,51с; TypeScript PASS.

**TESTED — полный локальный путь.** `python scripts/verify_pilot_browser.py --suite pilot --case manual_supplier_entry --channel chrome --report .cache/supplier-price-correction-comparison-live-dec06-r2.json` — 1/1 REAL/TEST, 86,78с. Созданы поставщик и kg/L предложения, сравнение627.5/1470.6₸, выбранная пара открыта через CTA, цена980.40→1000.000000001, preview не изменил данные, review/commit/replay корректны. Остатки и прежде сохранённые планы не изменены. Первичные mock ожидания корректировались по DOM; здесь приведён финальный прогон.

**NOT TESTED.** PostgreSQL, физический телефон и облако. Нет интеграции с фактическим складом поставщика или автоматического обновления его прайса. **IN PROGRESS.** Полная Python-регрессия; история цены по конкретной паре; групповое явное «не предлагалось» для пустых блюд. **BLOCKED.** Нет.

## Изменение цены предложения с историей и защитой от конфликтов

**DONE.** Admin может исправить только unit_cost_kzt существующего supplier_offers через прежний correction preview/commit. Причина 3–1000 символов обязательна; pack/min/max/lead/IDs/source сохраняются в прежнем виде. Полномочия OPERATIONAL_KINDS не расширены. Ограничение проверяется на preview и commit, цена привязана к просмотренному содержимому, expected hash+revision защищают от одновременной правки и ABA. История RecordRevision, аудит и идемпотентный receipt сохраняются. Утверждённые заказы/экспорт не переписываются, непринятый расчёт становится stale. Контракт и решение обновлены.

**TESTED.** PYTHONPATH=tests; `python -X utf8 -m unittest -v test_supplier_offer_price_correction test_supplier_catalog_entry test_import_transactions test_import_public_source` — 34/34, 26,642 с (.cache/supplier-price-correction-api-dec06.log). `python -X utf8 -m unittest -v test_import_lineage test_import_parser test_import_migration` — 27/27, 8,484 с (.cache/supplier-price-correction-lineage-dec06.log). Всего61: настоящий worker/solver, frozen approval/exports, двое admin, роли/tenant, REAL source, точные цены/ноль, атомарный отказ смешанного пакета, изменение условий/черновика, replay/ABA. Первый targeted запуск выявил некорректный REAL fixture с двумя точками при одном источнике; fixture исправлен перед итоговым проходом. `python scripts/generate_contracts.py` — PASS.

**IN PROGRESS.** Форма цены и настоящий сквозной путь; полная Python-регрессия новых общих reader/import изменений. **NOT TESTED.** PostgreSQL и облако. **BLOCKED.** Нет.

## Бумажный лист отбора с партиями и видимым дефицитом

**DONE.** Проверенный ready/shortage лист печатается целиком: потребность/остаток/отбор/дефицит с точными десятичными строками, kg/L отдельно, FEFO партии и сроки, план и рецепты, источник, время и версия журнала. Фильтр и экранные галочки не скрывают строки: бумажные квадраты пусты. Снимок копируется до печати, не выполняет API mutation и не проводит склад. Общий printSlot не позволяет накладывать лист отбора, план приготовления и отчёт потерь; освобождается после диалога, явного закрытия, ошибки и ухода со страницы. CSS и design token provenance обновлены.

**TESTED.** Chrome `node node_modules/@playwright/test/cli.js test --config .cache/shift-demand-playwright-dec05.cjs kitchen_picklist.spec.ts production_print.spec.ts kitchen_loss_print.spec.ts` — 29/30, 3,1 мин: одна ошибка нового теста ожидала Qyzylorda вместо заданного fixture Asia/Almaty. После исправления ожидания и уточнения SPA ухода: targeted `--grep 'paper picklist|Kazakh paper|share one print slot'` — 3/3, 34,3 с. Всего 31 уникальный сценарий имеет успешный проход; новый сценарий проверяет взаимное исключение двух видов печати. `node node_modules/typescript/bin/tsc --noEmit` — PASS. Осмотрен .cache/dec06-picklist-print-long.png: длинные коды перенесены, точные количества не обрезаны; геометрический тест также проверил границы ячеек, повторяемый заголовок и break-inside avoid. Проверены синтетический источник, известный ноль, дефицит 10^-9 L, ошибка print, отказ afterprint, явное закрытие и повтор после SPA-перехода.

**NOT TESTED.** Физический принтер, PDF-разбиение на страницы, мобильный системный диалог печати. Браузерный window.print в тестах заменён контролируемой функцией; CSS проверен в Chrome print media. **BLOCKED.** Нет. **IN PROGRESS.** Сравнение предложений и изменение цены с историей.

## Поставщик без CSV и навигация склада по реальным правам

**DONE.** Admin вводит поставщика и предложение через формы существующего preview/commit. Каталоги читаются полностью постранично; source/tenant/branch recheck, decimals и string ID сохраняются. Сумма упаковки точна до 18 десятичных знаков; offer lead вводится отдельно от обычного срока поставщика. После receipt можно добавить следующую запись. Existing pair не перезаписывается. Warehouse меню показывает Сегодня/Склад/Данные, разрешённые сменные листы и чтение банкетов. Команды и вторичные ссылки согласованы; запрещённая прямая ссылка объясняется до запроса чужого API. Forecast-return контекст не подтягивает запрещённые документы для warehouse.

**TESTED.** Финальный Chrome `node node_modules/@playwright/test/cli.js test -c .cache/receipt-draft-dec05.cjs warehouse_navigation.spec.ts manual_supplier_entry.spec.ts manual_ingredient_entry.spec.ts --output .cache/catalog-warehouse-cross-role-dec06` — 15/15, 43 с. Матрица warehouse_navigation/workday_navigation/predas_shell — 16/16, 53,7 с. TypeScript — PASS. До финала исправлены устаревшее ожидание warehouse deep link и гонка fixture (ожидался запрос, а не ответ preview); отдельно точный продукт 999999999999.999999999 × 0.000000001 и 10^-18 — PASS.

**TESTED — реальные API.** `python scripts/verify_pilot_browser.py --suite operations --case supplier_order --channel chrome --report .cache/warehouse-role-menu-live-dec06.json` — 1/1, 210,03 с: warehouse меню, чтение банкетов, прямой HTTP 403 на управленческую закупку, обычная приёмка. `verify_pilot_browser.run_case('manual_supplier_entry', which('node'), 'chrome', fresh_folder)` через .cache/diag_manual_supplier_dec06.py — 1/1 REAL/TEST; .cache/manual-supplier-browser-diagnostic-dec06.json. Поставщик 00081, kg/L предложения, 313.75/735.3 ₸ за пакет, min/max, lead0/2, replay без дублирования, склад/закупки не изменены. Первый CLI live отказал на test locator; исправленный обычный runner прошёл. Время успешного supplier live не измерялось. Case зарегистрирован для `--suite pilot --case manual_supplier_entry`.

**NOT TESTED.** PostgreSQL, физическое устройство, облако. **IN PROGRESS.** Сравнение полной стоимости предложений и явное обновление сохранённой цены. **BLOCKED.** Нет.

## Предложения поставщиков: проверка источника и пакетная загрузка

**DONE.** /suppliers читает предложения одним запросом для поставщиков текущей страницы и проверяет data_origin вложенных строк. Прежде на странице 200 поставщиков выполнялся 211 SELECT, а предложение REAL могло появиться в SYNTHETIC-ответе. Теперь число запросов не растёт с числом строк страницы, смешанный источник отклоняется. Пагинация supplier/ingredient стабильна по строковым ID. При конфликте справочника импорт больше не предлагает недоступный для этого вида correction; код ошибки и атомарность сохранены.

**TESTED.** PYTHONPATH=tests; `python -X utf8 -m unittest -v test_supplier_catalog_entry test_pilot_browser_cases test_api.ApiTests.test_import_transaction_duplicates_and_oracle test_api.ApiTests.test_import_preview_rechecks_scope_and_duplicates_at_commit test_api.ApiTests.test_supplier_order_only_after_approval_and_only_for_selected_recipient test_tenant_isolation` — 24/24, 41,253 с (.cache/manual-supplier-entry-regression-dec06.log). После правки текста: `python -X utf8 -m unittest -v test_supplier_catalog_entry test_import_lineage.ImportLineageTests.test_canonical_decimal_equality_preserves_ids_precision_and_stored_values` — 4/4, 5,942 с (.cache/manual-supplier-entry-conflict-dec06.log). Проверены роли, decimal, lead=0, строковые ID с нулями, min/max, replay и отсутствие операционных записей при отказе.

**IN PROGRESS.** Формы добавления поставщика/предложения и меню по ролям. **NOT TESTED.** PostgreSQL и облако. **BLOCKED.** Нет.

## Today по выбранным порциям и отдельный день кладовщика

**DONE.** Экран Today использует новый planning_basis, проверяет организацию, филиал, дату, источник и связанный документ. Выбранные порции отображаются до первой закупки, включая 0. Неизбранный вариант не подменяет рабочий; непроверенный выбор не переключается на прогноз. Ссылки сохраняют production_plan_id. Для warehouse отдельный экран с ожидаемыми поставками, приходом, остатками, сроками и очередью кухни без запроса к запрещённой управленческой сводке.

**TESTED.** Chrome planning_basis+first_week+workday_review — 34/34. today_outstanding_deliveries.spec.ts today_purchase_prices.spec.ts today_workflow.spec.ts — 42/42. Дополнительные роли/ссылки/RU/KK — 5/5. Live `python scripts/verify_pilot_browser.py --suite operations --case supplier_order --channel chrome --report .cache/warehouse-today-live-dec06.json` — 1/1, 111,36 с: warehouse login, отсутствие GET /dashboard, поставки, частичная приёмка и сторно. Live `python scripts/verify_pilot_browser.py --suite operations --case cooking_queue --channel chrome --report .cache/today-manual-planning-live-dec06.json` — 1/1, 50,42 с: selected30 после unselected99, переход Today → закупка с выбранным id, закрытие дня. `npm run build` — PASS, 1939 modules; `python scripts/generate_contracts.py` — PASS.

**NOT TESTED.** PostgreSQL, физическое мобильное устройство, облако. **IN PROGRESS.** Меню по ролям, ручной ввод поставщиков и предложений. **BLOCKED.** Нет.

## Основание Today: выбранный рабочий план и согласованное чтение

**DONE.** Необязательный planning_target_date в /dashboard возвращает отдельный planning_basis. Явно выбранный вариант имеет приоритет над новым непринятым прогнозом; закупка ищется по дате, прогнозу и immutable evidence за пределами пяти последних документов. До первой закупки доступны выбранные порции, включая ноль. Устаревший или непроверенный выбор не заменяется другим вариантом. Исторические latest_* остаются историей. /working-plan, закрытие дня и dashboard используют общий проверенный reader с source/timezone binding; чтение согласовано snapshot. OpenAPI обновлён.

**TESTED.** PYTHONPATH=tests; python -X utf8 -m unittest -v test_dashboard_planning_basis test_day_close_working_reference test_working_plan test_kitchen_picklist test_import_lineage.ImportLineageTests.test_dashboard_shares_selector_state_and_never_keeps_it_between_requests test_tenant_isolation.TenantIsolationTests.test_dashboard_reports_settings_and_audit_use_current_tenant test_api.ApiTests.test_dashboard_warning_counts_follow_branch_snapshot — 32/32, 72,532 с. Лог .cache/dashboard-working-planning-final-dec06.log. До исправления воспроизведено расхождение source freshness (.cache/working-source-before.log).

**IN PROGRESS.** UI Today и настоящий переход к закупке для выбранного варианта. **NOT TESTED.** PostgreSQL и облако. **BLOCKED.** Нет.

## Сверка готовки, быстрые отметки времени и передача смены

**DONE.** На закрытии дня по запросу показываются выбранный рабочий план, отметки кухни и отдельно введённые фактические порции с разницей. Неизмеренное не заменяется готовностью, разные варианты не складываются. Смена выбранной версии видна, stale/unknown не дают сравнение. Добавлена копируемая сводка закрытого дня из сохранённых строк, с явными пробелами и происхождением; неизвестный исторический режим подписан. Текущая REAL-смена получила явные кнопки времени stockout/refill по часам устройства в часовом поясе филиала. Они не появляются в SYNTHETIC/прошлой дате, не перезаписывают введённое и не отправляют запрос сами.

**TESTED.** `day_close_cooking.spec.ts` через `.cache/shift-demand-playwright-dec05.cjs` — 6/6 в сумме (первые 2 отказали из-за POST вместо PUT в fixture, после исправления2/2). `day_close.spec.ts kitchen_close.spec.ts` — 18/18. Live `python scripts/verify_pilot_browser.py --suite operations --case cooking_queue --channel chrome --report .cache/day-close-cooking-live-dec06.json` — 1/1, 146,03 с: выбранный 30 не подменён поздним 99, введено 28, прежние 25 показаны отдельно, фактический черновик сохранён. `day_close_handoff.spec.ts` через `.cache/pick-round-dec05.cjs` — 3/3 + 1 исторический режим. `day_close_clock.spec.ts` — 6/6, включая RU/KK, полночь, SYNTHETIC, прошлый день и неверный часовой пояс. После последних уточнений три целевых сценария — 3/3 и tsc — PASS.

**TESTED — геометрия.** На 390 px нашли и исправили обрезание последних колонок из-за расширения CSS grid. Реальный viewport таблицы теперь 314 px, карточка 358 px; клавиша ArrowRight открывает последнюю колонку. Длинный код переносится в истории, копирование и повторное открытие смены видны. Визуальный harness `.cache/day-close-visual.cjs` — 3/3, включая прежнюю таблицу продаж. Постоянная геометрическая регрессия с handoff — 5/5. Просмотрены снимки 390/1440 px, `.cache/dec06-ux-fixed-*`. `npm run build` — PASS до добавления быстрых часов; их финальная проверка выполнена Chrome и tsc.

**NOT TESTED.** Физическое устройство, настройка его реальных часов, PostgreSQL и облако. Для быстрых временных кнопок отдельный REAL/live сервер не запускался: они сохраняют уже существующие поля через прежний PUT. Буфер и телефонная геометрия проверены в Chrome. **IN PROGRESS.** Согласованный выбор рабочего плана на Today и ввод поставщиков без файла. **BLOCKED.** Нет.

## Незавершённые поставки на странице «Сегодня»

**DONE.** Сводка проверенных заявок последних 7дней показывает рабочие остатки, остановленное ожидание и неизвестные решения с отдельными переходами в нужный фильтр склада. Не выдумывает ETA/просрочку и сохраняет предупреждения о частичной проверке. Повторно использован общий валидатор точного филиала, даты, режима, источника, строк и остатков. Зависший GET отменяется через 30с, загрузка/отказ видны, основные действия Today продолжают работать. Необязательный timeout в useWorkdayData сохраняет прежнее поведение остальных экранов.

**TESTED.** `node node_modules/@playwright/test/cli.js test -c .cache/receipt-draft-dec05.cjs today_outstanding_deliveries.spec.ts stock_order_register.spec.ts order_delivery_expectation.spec.ts --output .cache/today-delivery-review-browser-dec06` — 30/30 (13 новых + 17 регрессий), затем отдельная проверка уточнённого нейтрального заголовка PASS. После добавления таймаута `today_outstanding_deliveries.spec.ts --output .cache/today-delivery-timeout-browser-dec06` — 14/14. `python scripts/verify_pilot_browser.py --suite operations --case supplier_order --channel chrome --report .cache/today-delivery-review-live-dec06.json` — 1/1, 107,50 с: переход с Today к заявке с остатком 0,75 kg после частичного прихода, решения, сторно и возобновления ожидания. TypeScript — PASS. Общая `npm run build` — PASS перед последним локальным добавлением timeout; окончательный timeout проверен 14 Chrome-сценариями и tsc.

**NOT TESTED.** Реальный поставщик, облако и PostgreSQL. **IN PROGRESS.** Согласование выбранного рабочего плана с главными действиями Today. **BLOCKED.** Нет.

## Закрытие смены использует выбранный рабочий план

**DONE.** Исправлена справка day-close: последний созданный черновик больше не заменяет явно выбранный рабочий вариант. plan_reference сообщает выбор, версию и актуальность. Без выбора, при изменившемся источнике или нарушенной привязке planned_portions остаётся null. Сохранённые фактические порции и ранее выданные квитанции не переписываются. Чтение проверяет один согласованный снимок без запросов на каждое блюдо.

**TESTED.** `python -X utf8 -m unittest discover -s tests -p test_day_close_working_reference.py -v` — 5/5, включая конкурирующую смену выбора, 41 блюдо без роста числа SQL-запросов, межфилиальный доступ и сохранение старых receipts. С PYTHONPATH=tests команда `python -X utf8 -m unittest -v test_day_close test_day_close_transfer test_day_close_archive_menu test_day_close_unserved test_poster_day_close test_kitchen_losses test_kitchen_waste_breakdown test_cooking_queue` — 81/81 за 486,612 с, `.cache/day-close-reference-regression-dec06.log`. Расширенный локальный Chrome/API-сценарий `.cache/day-close-cooking-live-dec06.json` — 1/1 за 146,03 с: после рабочего плана30 создан невыбранный99, справка осталась30, ручной факт28 сохранён отдельно. UI этой сверки готовится отдельным коммитом.

**NOT TESTED.** PostgreSQL, производственная база и облачная версия. **IN PROGRESS.** Сверка готовки и передача закрытой смены в интерфейсе. **BLOCKED.** Нет.

## Для каких блюд нужно сырьё и свежесть очереди

**DONE.** В листе отбора ингредиент раскрывает блюда, порции, нормы нетто, выход и версии действующих рецептов. Клиент независимо складывает рациональные потребности и проверяет общий ceil до 9 знаков. Общий запас не раздаётся нескольким блюдам повторно. У приблизительного количества стоит знак ≈. Повреждённые единицы или версии дают неизвестный расход. Одноимённые блюда в очереди различаются по исходным кодам. API явно сообщает plan_freshness даже когда закрытие смены или прошедший день запрещает запись по другой причине. Общий проверяющий модуль cookingBoard используется экраном очереди и готовящейся сверкой факта.

**TESTED.** `python -X utf8 -m unittest discover -s tests -p test_kitchen_picklist.py -v` — 8/8 (45,058 с). Chrome через `.cache/pick-round-dec05.cjs`: `cooking_queue.spec.ts picklist_meal_uses.spec.ts -g 'одноимённые|две трети|повреждение версии|қоймадағы'` — 5/5 (19,5 с); `cooking_queue.spec.ts -g 'на закрытой смене'` — 1/1 (13,6 с). `python -X utf8 scripts/verify_pilot_browser.py --suite operations --case kitchen_picklist --channel chrome --report .cache/picklist-uses-live.json` — 1/1 (61,24 с). Три целевых HTTP-теста test_cooking_queue на обычный, закрытый/устаревший и REAL прошлый день — 3/3; отчёт `.cache/cooking-plan-freshness-dec06.log`. `node node_modules/typescript/bin/tsc --noEmit` — PASS. Контракты повторно сгенерированы, новых типизированных путей OpenAPI нет.

**NOT TESTED.** PostgreSQL, физический склад и планшет. Полный Python-набор не повторялся в этом шаге. **IN PROGRESS.** Сверка плана с измеренным приготовлением при закрытии дня. **BLOCKED.** Нет.

## Решение по дальнейшему ожиданию недопоставки

**DONE.** Управляющий может выбрать «Больше не ждём поставку» или «Снова ждём поставку» для конкретной утверждённой заявки и поставщика с причиной. Миграция 0026 хранит решения append-only с версией, датой, автором и проверенной основой сверки. CAS и идемпотентность защищают гонку и повтор. Другая приёмка после чтения требует обновления. Решение не меняет упаковки, остаток или накладные и не мешает позднему приходу. Реестр сохраняет фильтр всех физических остатков и отдельно показывает остановленное ожидание. Историческая дата учитывает только решения до этой даты; повреждённое решение остаётся неизвестным без сокрытия физического остатка.

**TESTED.** Python `test_order_expectation*.py` — 9/9 (7 HTTP + 2 миграции SQLite); `test_stock_order_register` и `test_stock_order_receipts` — 18/18. Chrome через `.cache/receipt-draft-dec05.cjs`: `order_delivery_expectation.spec.ts` — 10/10, 33,9 с; предыдущий совместный прогон с `stock_order_register.spec.ts` — 15/15 (8 решений + 7 реестра). Проверена цепочка потерянный ответ → 403 → восстановление с тем же ключом. `python scripts/verify_pilot_browser.py --suite operations --case supplier_order --channel chrome --report .cache/order-expectation-live-dec06.json` — 1/1, 127,42 с на отдельных API/SQLite. Остаток 0,75 kg сохранился после решения, поздний приход разрешён, после сторно ожидание возобновлено v2, физических движений осталось 3. `node node_modules/typescript/bin/tsc --noEmit` — PASS для набора приёмки. OpenAPI обновлён.

**NOT TESTED.** PostgreSQL, реальные договорённости с поставщиком и облако. **IN PROGRESS.** Подсказки текущего рабочего плана при закрытии смены и связь сырья с блюдами. **BLOCKED.** Нет внешних блокеров для локального этапа.

## Расчёт сырья на число порций и актуальная передача проекта

**DONE.** В рецептах появился расчёт по количеству порций и дате действующего рецепта. Использован существующий read-only API. Клиент независимо проверяет свидетельства рецепта и ceil до 9 знаков после применения выхода один раз, не смешивает kg/L, убирает прежний результат при изменении входных полей и освобождает форму после таймаута. README объясняет очередь готовки, отбор, калькулятор и сверку приёмки. CLOUD_HANDOFF теперь указывает текущую продуктовую ветку и отмену дальнейшего деплоя, сохраняя прошлые результаты.

**TESTED.** `node node_modules/@playwright/test/cli.js test --config .cache/shift-demand-playwright-dec05.cjs tests/e2e/recipe_batch.spec.ts` — 3/3 в Chrome, включая отказ при неверной арифметике и повтор после зависания. Предварительный запуск пришлось остановить из-за повторного закрытия уже открытого accordion в тесте; сценарий исправлен. `python scripts/verify_pilot_browser.py --suite operations --case kitchen_picklist --channel chrome --report .cache/recipe-batch-live-dec06.json` — 1/1, 59,47 с: 25 порций требуют 2,5 kg при net 0,08 и yield 0,8, движений склада после расчёта не добавилось. `npm run build` — PASS для новых компонентов до последнего добавления таймаута; финальный таймаут проверен Chrome-сценарием.

**NOT TESTED.** Реальные данные предприятия, PostgreSQL и облако. Большие исследовательские расчёты повторно не запускались. **IN PROGRESS.** Продолжение функций кухни и работы с заказами. **BLOCKED.** Нет.

## Текст расхождений для поставщика после приёмки

**DONE.** Из сверки утверждённой заявки можно скопировать недопоставку, излишек, неизвестные цены и связанные накладные со сторно. Текст независимо сверяет количества и стоимость по фактическим партиям, сохраняет kg/L и десятичную точность, показывает источник и дату. При отказе буфера можно выделить текст вручную. Повреждённый или устаревший ответ не используется. Копирование ничего не отправляет поставщику.

**TESTED.** `node node_modules/@playwright/test/cli.js test -c .cache/receipt-draft-dec05.cjs stock_order_discrepancy.spec.ts stock_order_fulfillment.spec.ts --output .cache/receipt-discrepancy-tests` — 26/26 (9 новых + 17 прежних). Дополнительно `stock_order_discrepancy.spec.ts --grep 'повреждённая строка|при смене даты'` — 2/2. `python scripts/verify_pilot_browser.py --suite operations --case supplier_order --channel chrome --report .cache/receipt-discrepancy-live-dec05-v2.json` — 1/1, 108,21 с на отдельной SQLite/API. Первый live отказал из-за ошибочного ожидания TEST вместо DEMO в тесте; ожидание исправлено. `node node_modules/typescript/bin/tsc --noEmit` и общая `npm run build` — PASS.

**NOT TESTED.** Реальные накладные предприятия, облако и отправка сообщений. **IN PROGRESS.** Решение управляющего о дальнейшей недопоставке. **BLOCKED.** Внешних зависимостей для локальной реализации нет.

## Общая очередь готовки выбранного рабочего плана

**DONE.** Добавлена `/cooking` с серверными отметками «ожидает / в работе / готово», автором и временем. Отметки относятся к конкретному выбранному плану. Предыдущая готовка остаётся видимой при замене плана; повторный старт требует причины и подтверждения. Готовность не меняет фактические порции, продажи или склад. Миграция 0025 создаёт пустой append-only журнал. Сохранение проверяет версию плана, ревизию блюда, филиал, роль, дату, источник, CSRF и ключ идемпотентности. Включение удержания экрана явно запрашивает поддержку устройства и освобождает её при уходе со страницы.

**TESTED.** Python `tests.test_cooking_queue` и `tests.test_cooking_queue_migration` — 10/10 на SQLite, включая одновременное действие двух менеджеров, отказ вставки и повторную миграцию. Chrome через `.cache/pick-round-dec05.cjs` — 5 первоначальных + 1 фильтр + 2 проверки восстановления связи в `cooking_queue.spec.ts`; `workday_navigation.spec.ts predas_shell.spec.ts` — 11/11. Команда `python scripts/verify_pilot_browser.py --suite operations --case cooking_queue --channel chrome --report .cache/cooking-queue-night-live.json` — 1/1 на отдельных API/worker/SQLite, две браузерные сессии. `kitchen_picklist_round.spec.ts` через `.cache/shift-demand-playwright-dec05.cjs` — 2 существующих + 3 новых теста удержания экрана. `npm run build` — PASS. Контракты маршрутов и OpenAPI обновлены для данного набора. Снимок очереди 390 px просмотрен.

**NOT TESTED.** PostgreSQL, физический планшет/телефон и поведение энергосбережения на устройстве. Wake Lock проверялся браузерным двойником. Полный Python-набор и новые облачные развёртывания не запускались. **IN PROGRESS.** Дальнейшее удобство приёмки и кухни. **BLOCKED.** Для локального этапа отсутствуют.

## 2026-12-05 · Отбор сырья, недопоставка и ближайшие заказы

- DONE. Повар отмечает партии в листе отбора и фильтрует оставшиеся. Количества сохраняют точность по кг и литрам отдельно, дефицит остаётся видимым. Отметки действуют в открытой странице и сбрасываются при изменившемся основании.
- DONE. Недополученные ингредиенты заявки можно перенести в пустую накладную. Фактическое количество вводится при приёмке или выбирается явной кнопкой после сверки полного остатка. При смене дня и разделении партии подсказка очищается. Заполненный документ защищён.
- DONE. В банкетах доступен обзор подтверждённых заказов на семь дней и раскрытие блюда до отдельных заказов. Демосценарий ограничен исходной датой. Из предупреждения о сроках открывается пересчёт нужного филиала и даты, рядом показано число просроченных и истекающих партий.
- DONE. Поиск команд находит повседневные действия по словам на двух языках. Команды учитывают роль, выбор сохраняет филиал. Добавлены приёмка, сверка остатков, банкеты, итоги дня, листы смены и сроки годности. Клавиатурный фокус остаётся в окне поиска.
- TESTED. unittest test_workday_tasks.py 8/8, test_service_day_readmodels.py 11/11, test_meal_reservations.py 9/9. Chrome с тестовыми HTTP-ответами прошёл expiry_actions 10/10, workday_navigation 8/8, stock_order_fulfillment 17/17, kitchen_picklist_round 2/2, meal_reservations 7 уникальных сценариев. Парсер приёмки 3/3. Изолированные Chrome-сценарии с настоящими локальными API/SQLite прошли expiry_actions, kitchen_picklist, supplier_order и meal_reservations, по одному сквозному сценарию каждый. TypeScript прошёл, контракты регенерированы.
- IN PROGRESS. Общая очередь готовки с сохранёнными отметками сотрудников и лист расхождений после приёмки.
- NOT TESTED. Эти изменения на облачной версии и эксплуатация на данных предприятия.

## 2026-12-05 · Полная поставка одного ингредиента по нескольким ценам

- DONE. При полном получении заказанного количества система суммирует строки заявки по их утверждённым ценам и сравнивает с суммой действующих накладных. Экран показывает фасовки, количества и цены, из которых сложился итог. Пока распределение количества между ценами неоднозначно, разница остаётся неизвестной.
- DONE. В списке связанных накладных видны партии и количества. При отмене прихода видны реквизиты сторно, а исходный приход исключается из принятого количества. В проверочном примере заказ на 73 ₸ получил подтверждённые накладные на 84 ₸. После сторно второй накладной снова остаются к приёмке 3 кг.
- TESTED. Набор unittest test_stock_order_receipts.py прошёл все 10 проверок. Команда npm run build завершилась успешно. Playwright с локальным Vite и тестовыми HTTP-ответами прошёл все 11 сценариев stock_order_fulfillment.spec.ts в Chrome, включая неполную поставку, повреждённые суммы и просмотр партий на двух языках. Выполнена команда python scripts/generate_contracts.py.
- NOT TESTED. Фактические накладные поставщиков и применение на действующем предприятии. Оплата по накладным не входит в этот расчёт.

## 2026-12-05 · Разбор невыданных порций и проверка плана повара

- DONE. После закрытия смены управляющий видит в сверке продажи, отдельно подсчитанные невыданные порции, время окончания блюда и возвращения на раздачу. Неизвестное количество отличается от записанного нуля. Время отсутствия вычисляется для двух согласованных отметок в пределах дня.
- DONE. Новая заметка разбора сохраняет подтверждённые сведения на момент решения. После переоткрытия и исправления смены текущие наблюдения обновляются. Старые заметки и архивные сверки сохраняют исходные данные. Ошибка прогноза по-прежнему сравнивается с продажами.
- DONE. В черновике приготовления по каждому блюду можно сверить предложенное поваром количество со сменами за прошлые 28 дней, когда блюдо заканчивалось. Для 2 проданных и 7 запрошенных, но так и не выданных к концу смены, план из 6 порций оказался бы ниже зафиксированных запросов минимум на 3. При неизвестном числе невыданных для сравнения используются только подтверждённые продажи. Черновик остаётся под управлением повара.
- TESTED. Наборы unittest test_forecast_review.py (17), test_forecast_debrief*.py (9) и test_unserved_report.py (6) прошли. В Chrome прошли 8 сценариев forecast_debrief/production_unserved с тестовыми HTTP-ответами и проверки сверки на русском и казахском. Два изолированных сценария с реальными локальными API, SQLite и worker прошли через scripts/verify_pilot_browser.py: pilot/production_unserved и service/forecast_debrief. Восстановление после повторного открытия смены и сохранность старой заметки проверены.
- NOT TESTED. Эксплуатация в заведении и влияние на фактический спрос. Изменения в рабочей ветке продукта, облачный выпуск не запрашивался.

## 2026-12-04 · Облачный сценарий пройден на бесплатных тарифах

- DONE. Исправление опроса задач `08105bc` запушено в origin/codex/cafe-pilot-20261110. Render `dep-dc96k568bjmc738h02k0` Live, Pages `f7027f4c-a394-414e-b6c7-4f759e5b3f7a` completed/success. Render остался Free 512 MB, Supabase Free; платные услуги не включались.
- TESTED. `python -X utf8 -m unittest discover -s tests -p test_run_status.py -v`: 8/8, 6,267 с. `git diff --cached --check` и `python scripts/check_secrets.py --staged --no-report`: без ошибок/находок для продуктового коммита.
- TESTED. Реальный Chrome на predas.pages.dev: регистрация, загрузка SYNTHETIC, выход/вход, ошибочный CSV отклонён, предпросмотр/commit двух неизменённых продаж, история/экспорт продаж, остатки. HGB `ab843e7a2d824cc9b79dc2ec483beeb1` восстановлен после истечения старого захвата и завершён в 12:24:25 Asia/Qyzylorda. Закупка `91f2f90c7d274b94843c791d5a9c5541` завершена в 12:25:48, явное тестовое утверждение — 12:26:46, версия 2 и одна запись plan.approved видны в аудите. Заказ поставщику не отправлен.
- TESTED. Скачанный утверждённый CSV: 1 summary, 14 requirement, 8 purchase; 30 упаковок, 76 194 ₸ из 150 000 ₸, 0 дефицитов. Независимый Decimal-пересчёт проверил стоимость, целые упаковки, MOQ/максимумы, нулевой срок предложения, однократный выход сырья, закупленные количества и вместимость. SHA-256 `12611f9747c9bb9cea80ac04d0058d0daf66e068cf6366136f0dc62694c8e4c5`. Протокол: artifacts/verification/cloud-acceptance-20261204.json.
- DONE. CLOUD_HANDOFF.md, FINAL_REPORT.md и облачная инструкция отражают фактическую приёмку. Тестовый кабинет явно помечен SYNTHETIC; старая база не переносилась, владельцу доступна новая регистрация.
- NOT TESTED. Реальные данные бизнеса, конкурентная/длительная нагрузка в 512 MB, холодный старт после простоя и native-устройство в этом прогоне. Прежние OOM 11:32 и 11:52 остаются в истории; один успешный сценарий не означает промышленную готовность. Полный тяжёлый regression повторно не запускался без причины.
- BLOCKED. Для пройденного демонстрационного облачного сценария внешних блокеров нет. TODO: пилот с данными реального заведения и отдельная проверка ёмкости Free перед клиентской нагрузкой.

## 2026-12-04 · Бесплатный тариф сохранён; статусы задач без загрузки снимков

- DONE. Владелец выбрал сохранить Free. Платный тариф не подключался. Повторный Render HGB на 5ef847b также прерван превышением 512 MB (Events, 11:52 Asia/Qyzylorda); оптимизация одних импортов не доказала облачную готовность.
- DONE. Найдена лишняя загрузка полных frozen sales snapshots при GET /runs и GET /runs/{id}. Оба наблюдения теперь выбирают только поля статуса/времени; организация, роль, филиал, порядок и пагинация сохранены. Неожиданное ленивое чтение остальных колонок запрещено для этих запросов.
- TESTED. Отдельный настоящий API + worker + HGB через HTTP в Linux cgroup 512 MiB на предшествующей версии: 12 прогнозов, 19,171 с, пик 433 537 024 байта, OOM=0. SQLite, один запуск; это не проверка Supabase или прежних больших снимков задач.
- IN PROGRESS. Целевые проверки прав и запросов статуса; публикация и новый облачный запуск на Free. CSV, вход/выход и экспорт продаж в облаке уже проверены.
- NOT TESTED. Завершённая облачная закупка/утверждение/аудит, реальные данные и конкурентная нагрузка. Не считать временно зелёный health доказательством работающего ML.

## 2026-12-04 · Обнаружено превышение памяти Render; отложена загрузка ML

- TESTED. Исправление захвата a30c374 опубликовано: Render dep-dc95qkm0tbcc73d6s7eg Live; Cloudflare 6d59c71c-7c69-4688-9a4e-fdbf28cfd76f успешно. На основном адресе прошли отклонение отрицательных units_sold, preview и commit двух неизменённых строк без дублей, просмотр продаж и скачивание daily_sales.csv.
- BLOCKED (для версии a30c374). HGB запустился, но Render Events подтвердил превышение 512 MB и перезапуск 11:32 по Asia/Qyzylorda. Этот запуск не считается успешным. Оставшаяся running-задача ждёт штатного истечения захвата; её данные вручную не менялись.
- DONE. API и supervisor больше не загружают sklearn и scipy.optimize при обычном импорте engine. Библиотеки загружаются в момент fit/решения MILP; ограничение потоков действует после первого импорта. Параметры моделей, расчёт потребности и независимая проверка решения сохранены.
- TESTED. test_engine*.py: 17/17 за 16,330 с. test_worker_process.py, test_auto_history.py, test_prep_upper.py, test_demand_outlook.py, test_forecast_explanation.py: 45/45 за 52,839 с. test_day_factors.py: 10/10 за 50,235 с. Новый тест отдельно запускает API, engine и supervisor в свежих интерпретаторах и проверяет отсутствие преждевременной загрузки тяжёлых библиотек.
- TESTED. Linux/Docker: импорт engine до 121 424 KiB, после 38 556 KiB. scripts/verify_calculation_memory.py в cgroup 512 MiB: HGB по 8 772 строкам, 12 блюдам и двум годам, плюс отдельные idle API/supervisor; пик 226 881 536 байт, OOM=0, расчёт 6,018 с. Это проверка памяти без HTTP-нагрузки и PostgreSQL pool. [Измерение](../artifacts/verification/cloud-calculation-memory-20261204.json).
- IN PROGRESS. Публикация оптимизации и повторный облачный HGB → закупка → явное утверждение → аудит → экспорт.
- NOT TESTED. Завершение этого процесса в облаке на оптимизированной версии, реальные данные и многопользовательская нагрузка.

## 2026-12-04 · Supabase подключён; исправлена ложная отмена расчёта

- DONE. Владелец исправил пароль; из подготовленного DATABASE_URL удалены только три начальных пробела. Render dep-dc95ckmq1p3s73ci9n70 на 7601d73 — Live, API и worker стартовали. Пароль не извлекался и не сохранялся в проекте.
- TESTED. Прямые health/ready вернули 200; OpenAPI содержит 122 пути и совпадает по канонической SHA-256 с веткой. В Chrome на основном predas.pages.dev прошли регистрация отдельного SYNTHETIC-кабинета и загрузка демоданных. Первый HGB-прогноз завершился JOB_ACCESS_REVOKED, что не выдаётся за успешный расчёт.
- DONE. Read-only SQL подтвердил extra_float_digits=0 и округление только возвращаемого текста double. claim_is_active теперь проверяет точное время захвата в SQL, как heartbeat/публикация; проверка прав сохранена. Регрессия проверяет также соседнее значение double и отзыв прав.
- TESTED. python -X utf8 -m unittest discover -s tests -p test_worker_security.py -k rounded_float -v: до исправления воспроизведён FAIL. После исправления python -X utf8 -m unittest discover -s tests -p 'test_worker*.py' -v: 69 случаев за 22,758 с, 68 прошли, 1 пропущен (POSIX SIGTERM на Windows), ошибок нет. Отдельно test_worker_security.py и test_worker_process.py на локальном PostgreSQL 17.11: 25/25, без пропусков, исходники в процессе не менялись. [Отчёт PostgreSQL](../artifacts/verification/postgres-worker-lease-20261204.json).
- IN PROGRESS. Публикация исправления и повторный облачный прогноз, закупка, явное утверждение, аудит и экспорт.
- NOT TESTED. Облачный сквозной процесс после исправления, реальные данные предприятия и нагрузка. Полная тяжёлая регрессия не повторялась.

## 2026-12-04 · Проверка облачного запуска и блокер пароля

- DONE. Supabase predas создан, Healthy, Data API отключён; Cloudflare и Render используют codex/cafe-pilot-20261110. Коммит cd43511 отправлен в origin.
- TESTED. GitHub Cloudflare Pages check для cd43511 завершился success, deployment 13c29929-2a78-4272-80db-38ef0632e98f. В Chrome открывается основной адрес с названием Predas; приложение ожидает API. HTTP health и ready на Render завершились TimeoutError. Журнал нового серверного запуска показывает доступ к pooler и password authentication failed.
- BLOCKED. Инструмент чтения пароля вернул маску, которую агент ошибочно сохранил вместо секрета. Наличие маски в DATABASE_URL подтверждено булевой проверкой формы без раскрытия пароля. Реальный первоначальный пароль недоступен; смена пароля в браузере требует ручного действия владельца. Открыты формы Supabase Reset database password и Render Environment с ещё не сохранённым шаблоном подключения.
- IN PROGRESS. После исправления владельцем: Save, rebuild, and deploy → проверка статуса Render → health/ready → регистрация, SYNTHETIC-данные, прогноз, закупка, явное утверждение, аудит и экспорт.
- NOT TESTED. Применение миграций и рабочий процесс в облаке. Локальная тяжёлая регрессия не повторялась. Документационный коммит пропускает автоматический Render-деплой через [skip render], чтобы не повторять известный отказ до исправления секрета.

## 2026-12-04 · Подключение облачных служб

- DONE. Вход владельца в Supabase и Cloudflare подтверждён. Создан пустой Supabase predas Free/Nano во Frankfurt, Data API отключён. Сессионное подключение PostgreSQL с SSL сохранено только в окружении Render. Production-ветка Cloudflare и ветки Blueprint/сервиса Render переведены на codex/cafe-pilot-20261110. Адрес Pages API проверен, ALLOWED_ORIGINS сохранён для основного сайта.
- TESTED. Панель Supabase показывает Healthy. Cloudflare подтвердил выбранную production-ветку. Первая попытка Render с новым кодом завершилась ошибкой DNS прежней базы; причина прочитана в журнале, результат не считается успешным.
- IN PROGRESS. После замены DATABASE_URL запущена отдельная сборка Render dep-dc94mql9el5s73akcla0 коммита 342324c. Этот коммит документации запускает первую публикацию новой production-ветки Pages.
- NOT TESTED. Миграции через новый pooler, готовность API и полный пользовательский сценарий на публичном адресе. Локальная тяжёлая регрессия не повторялась.

## 2026-12-04 · Подготовка обновления облачного стенда

- DONE. Указана ветка текущего продукта в render.yaml. Инструкция описывает существующий адрес Pages, новый клиент и продолжение настройки прежнего API с базой Supabase. Пользователь подтвердил возможность начать с пустой базы.
- TESTED. GitHub и Render подтвердили прежний серверный деплой 7d2e8bc. Новый клиент a8dcebd опубликован Cloudflare, его API вернул 503 API_NOT_CONFIGURED. В панели Render отсутствует прежний ресурс БД; в журнале API ошибка разрешения её адреса. Локально прошли все 6 проверок конфигурации облака за 1,390 с.
- IN PROGRESS. Для Supabase и Cloudflare требуется вход владельца в уже открытые панели.
- NOT TESTED. Новая база, применение миграций в облаке, обновлённый API и рабочий процесс после развёртывания.

## 2026-12-04 · Сохранение по просьбе пользователя и остановка разработки

- DONE. На рабочей ветке сохранены изменения продукта, материалы проверки и руководства. Дополнительный прогон после правки печати остановлен по просьбе пользователя. Обработано 100 из 653 случаев, полного итогового отчёта этого запуска нет. Приватные браузер, API и worker остановлены.
- TESTED. В многостраничном PDF по 60 блюдам на русском и казахском подтвердились все 60 кодов и количеств в каждом документе, включая 0 у последней позиции. Оба документа заняли по четыре страницы; на продолжениях присутствовали заголовки таблицы. [Проверка A4](../artifacts/verification/kitchen-multipage-a4-20261204.json)
- TESTED. В распакованном промежуточном ZIP `6e9fe61` выполнен вход через Chrome и показана заявка из четырёх строк на обоих языках. Сверены 21 упаковка и 66 023 ₸, на экране шириной 390 px поле с казахским текстом поместилось. [Отчёт получателя](../artifacts/verification/recipient-chrome-order-20261204.json)
- NOT TESTED. Полный стандартный прогон на коммите `da11e8a` до конца не выполнялся. Последний завершённый полный прогон Chrome — 590 успешно и 62 условно пропущенных на `6e9fe61`; для исправленной версии отдельно прошли 18 проверок печати. Итоговый ZIP данного контрольного состояния до остановки не собирался.

## 2026-12-04 · Руководства получателя, дипломный отчёт и доказательства печати

- DONE. В основном README описано, как распаковать архив в новый каталог, проверить внешнюю SHA-256, пройти рабочий день и интерпретировать опыты на реальных и синтетических данных. В русском и казахском руководствах уточнены старт, остановка, первый вход и режимы предприятия. Итоговый отчёт содержит конкретный план проверки эффекта в первом заведении Казахстана. В передаче проекта указаны исходники, регрессионные проверки и следующая задача пилота.
- TESTED. Пример PowerShell прошёл синтаксическую проверку. Проверены адреса новых относительных ссылок, фактические имена и размеры трёх APK. Результаты защищённой сессии Android опубликованы с исходной SHA рабочего APK. [Руководство Android](../apps/mobile/ANDROID_PREVIEW.md)
- TESTED. В версии `da11e8a` blob исправленного CSS, регрессионного теста и всех шести контрактов совпали с независимой производственной сборкой. Четыре фактических PDF сверены по тексту, геометрии и контрольным суммам. [PDF](../artifacts/verification/kitchen-a4-pdf-20261204.json) · [Сборка](../artifacts/verification/web-build-print-contracts-20261204.json)
- NOT TESTED. Касса и экономический эффект реального клиента, физический Android-телефон, печать на оборудовании заведения и публикация в магазине.

## 2026-12-04 · Длинное название блюда и количество на кухонном листе A4

- DONE. При физической вёрстке PDF Chrome длинное название блюда продолжалось внутри колонки порций. В печатной таблице разрешён перенос названия и непрерывного кода. Колонка количества сохраняет собственную ширину, восстановлена нижняя граница последней строки. Обычный экран и числа сохранённого рабочего плана используют прежнюю логику.
- TESTED. 14 проверок печатного представления и ещё четыре настоящих вывода Chrome в PDF прошли за 37,4 с. Проверены русский и казахский, короткие и длинные строки. На длинных строках имена и коды переносятся на четыре строки, 15 и 0 читаются отдельно. Производственная сборка TypeScript/Vite прошла. Генерация OpenAPI и контрактов изменила только отпечаток CSS.
- NOT TESTED. Печать на физическом принтере заведения.

## 2026-12-04 · Полный стандартный прогон Chrome на 6e9fe61

- TESTED. Полный набор на Windows, один Chrome и ноль повторных попыток. 652 случая за 1 547,189 с, 590 прошли, 62 условных пропущены, 0 падений, 0 нестабильных. Ранее упавшие два сценария прошли в этом полном запуске. Пять наборов локального шрифта проверены. Одноразовые API, worker, Vite и тестовая база удалены. [Полный отчёт](../artifacts/verification/windows-browser-final-6e9fe61-20261204.json) · [62 условных сценария в отдельных конфигурациях](../artifacts/verification/browser-optin-cross-run-matrix-20261204.json)
- TESTED. В Windows PowerShell отдельно проверен путь запуска с кириллицей и пробелом. Использовались распакованный ZIP, проверенные установленные зависимости и новый локальный SQLite. Сработали импорт, прогноз, утверждение, обе версии текста и CSV, затем штатная остановка освободила оба порта. [Проверка установки в локализованную папку](../artifacts/verification/recipient-windows-localized-path-20261204.json)

## 2026-12-04 · График покрытия диапазонов прогноза для защиты на казахском

- DONE. Опубликована [диаграмма по семи категориям блюд](../artifacts/research/stuttgart-intervals-20261204/interval-coverage-kk.png) с исходными дробями, процентами и номинальным ориентиром 80%. Показаны разные размеры знаменателя для группы и общего итога. [Команда воспроизведения](../artifacts/research/stuttgart-intervals-20261204/RESULTS_RU.md)
- TESTED. Счётчики сверены с 392 ранее сохранёнными дневными предсказаниями и фактами каждого метода. Во всех категориях по 56 наблюдений, покрытие в целом 290/392 против 326/392. PNG 1952 × 1216 проверен визуально, повторная отрисовка дала идентичный файл.
- NOT TESTED. Переносимость этих результатов на реальный филиал Казахстана.

## 2026-12-04 · Полная регрессия Python и границы проверок Windows

- TESTED. В независимой копии `6e9fe61` команда `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` завершилась с кодом 0 на Windows. Из 1 216 тестов прошли 1 213, пропущены три, длительность 1 562,738 с. Имена трёх пропусков сохранены в [отчёте Windows](../artifacts/verification/windows-python-final-6e9fe61-20261204.json).
- TESTED. Эти три теста отдельно прошли на тех же исходниках в Ubuntu/WSL с веб-зависимостями. Выполнились реальная остановка по идентификатору процесса, WebSocket Vite и обработка SIGTERM с завершением задания worker. [Три результата](../artifacts/verification/windows-skips-on-linux-6e9fe61-20261204.json)
- TESTED. Проверка заявки через настоящий TCP HTTP и PostgreSQL 16.15 за 40,117 с сверила два языка и два формата. Для поставщика 007 сохранены 2,25 кг и 2 л, нулевая цена и точная сумма 1 208,7225 ₸. Чужие филиал/организация, складская роль, старый и отклонённый планы получили предусмотренные отказы. Скачивания оставили аудит без изменений. [Отчёт PostgreSQL](../artifacts/verification/postgres-supplier-text-20261204.json)
- NOT TESTED. Производственная нагрузка сети заведений и реальная доставка заявки поставщику.

## 2026-12-04 · Независимость показателей потерь филиала от размера соседней точки

- DONE. Добавлена регрессионная проверка одной организации с двумя филиалами на одинаковых датах. При ограничении в две строки продаж малый филиал получает своё сравнение (200), а для четырёх строк запрошенного большого филиала API возвращает 422. Предикат филиала уже стоял до ограничения SQL. Бизнес-логика сохранилась.
- TESTED. На SQLite прошли все 11 тестов модуля. На PostgreSQL 16.15 прошли восемь HTTP-сценариев в независимых схемах. В экспериментальной копии при удалении только предиката филиала регрессия обнаружила ошибочный отказ малому филиалу. Текущая схема FastAPI совпала с контрактом. [Отчёт](../artifacts/verification/kitchen-comparison-branch-limit-20261204.json)
- NOT TESTED. Скорость запроса при объёмах коммерческой сети.

## 2026-12-04 · Передача утверждённого заказа на казахском и русском

- DONE. Управляющий открывает заявку одного поставщика, проверяет цены и количества по сохранённой версии, затем сам копирует текст или скачивает CSV. Подтверждение плана остаётся самостоятельным решением.
- TESTED. В Chrome прошли все четыре проверки интерфейса с управляемыми ответами и буфером обмена (12,5 с). Сквозной сценарий закупки с настоящим локальным API и отдельно собранным клиентом прошёл за 54,93 с. [Протокол браузера](../artifacts/verification/supplier-message-browser-20261204.json)
- TESTED. В Ubuntu/WSL из распакованного ZIP `6e9fe61` без Git при проверенных зависимостях оба языка и CSV совпали с утверждёнными строками по артикулу, фасовке, единице, цене и сумме. У выбранного поставщика четыре позиции, 21 упаковка, 66 023 ₸. Повтор утверждения оставил одно событие. С бюджетом 0 ₸ получили восемь дефицитов, запрос без явного согласия вернул 422. [Отчёт получателя](../artifacts/verification/recipient-supplier-text-6e9fe61-20261204.json)
- TESTED. На Windows прошла производственная сборка того же исходного кода. Файлы контракта данных и четырёх дизайн-контрактов воспроизведены, OpenAPI совпал со схемой FastAPI. [Сборка](../artifacts/verification/windows-build-final-6e9fe61-20261204.json)
- NOT TESTED. Участие реального поставщика в коммерческой закупке.

## 04.12.2026 — естественное истечение Android-сессии с SecureStore

TESTED. На отдельном Android 24 x86_64 эмуляторе установлен ранее собранный APK d833a07. После одного входа в искусственную DEMO-организацию эмулятор оставался в исходном процессе. С открытия сессии до перехода на склад прошло 908.07 с при штатном TTL 900 с. Во время ожидания зарегистрировано 0 HTTP-ответов, при действиях после истечения — режим proactive_before_protected_request, ответов HTTP 401 — 0. Склад подтвердил филиал и дату. После force-stop новый процесс восстановил доступ через SecureStore. Logout отозвал доступ, на следующем запуске показан вход без обращений к API.

NOT TESTED. Физический ARM64-телефон, iOS и внешний HTTPS сервер выходят за рамки опыта. Свидетельство и последовательность маршрутов сохранены в artifacts/verification/android-securestore-natural-expiry-20261204.json.

## 04.12.2026 · подготовка сборки Android из исходного ZIP

**DONE.** Сценарий сборки принимает опубликованный исходный ZIP через `--source-zip` и при необходимости сверяет внешнюю контрольную сумму. Состав и контрольные суммы проверяются до выбора исходников Expo, общего клиента и Gradle-конфигурации. Прежний путь сборки из Git сохранён.

**TESTED.** На Windows вне репозитория и без Git в PATH у ранее выпущенного ZIP и соответствующего коммита bc2b4c1 совпали все 19 путей мобильной сборки, 384 835 байт и идентификаторы Git. По 20 проверок на Windows и Linux. **NOT TESTED.** Повторная компиляция Gradle из этого ZIP. Ранее собранные APK проверены по отдельному протоколу. [Сопоставление мобильных входов](../artifacts/verification/android-release-sources-20261204.json)

## 04.12.2026 · текст утверждённой заявки поставщику

**DONE.** В утверждённом плане рядом с CSV доступен текст в KK/RU для одного поставщика. В нём указаны филиал, плановая дата, версия решения, упаковки, единицы, цены по сохранённым строкам и общая стоимость. Сотрудник раскрывает текст и отдельно нажимает «Скопировать заявку». Данных других поставщиков и внутренних причин решения в тексте нет. Сервер проверяет статус, версию, филиал и роль перед выдачей. Клиент сверяет область ответа перед показом текста.

**TESTED.** 12 серверных тестов прошли за 5,282 с без пропусков, включая дробные суммы, доступ и ошибки состояния. Выходные байты прежнего CSV совпали для обеих локалей в тесте с запятой и переводом строки. TypeScript прошёл. **IN PROGRESS.** Браузерные проверки раскрытия, копирования и живой выгрузки запланированы на собранном интерфейсе. **NOT TESTED.** Отправка реальному поставщику и приём заявки на его стороне.

## 04.12.2026 · поиск партии по блюду или ингредиенту

**DONE.** На экране «Что использовать первым» повар может найти партию с близким сроком по ингредиенту, номеру партии или названию и коду блюда из действующей рецептуры. Список просроченного и предупреждение о неполной инвентаризации остаются видны при любом поиске. Поиск использует уже загруженный срез. При переходе на другой период или в другой филиал он сбрасывается.

**TESTED.** TypeScript прошёл. В Chrome на собранном интерфейсе — 8/8 браузерных проверок за 15,5 с (искусственные ответы, KK/RU, ширина экрана 390 px). Дополнительный живой сценарий через настоящий API на изолированной SQLite — 1/1 за 18,15 с. Поиск по коду просроченной партии оставил её в отдельном списке, складские движения сохранились. [Результаты](../artifacts/verification/expiry-search-20261204.json)

## 2026-12-04 · Подтверждение отдельных браузерных сценариев

- DONE. Для всех 60 проверок, пропущенных по условиям среды в обычном запуске dedd30f5, есть отдельное подтверждение на сгенерированных базах. В полном Windows-прогоне 4638eb8 было 62 таких пропуска. Ещё два сценария, табличный ввод смены и учёт необслуженных порций, ранее прошли на 52058dc. Матрица связывает каждую проверку с платформой, версией и исполненными вариантами фикстуры.
- TESTED. В WSL Chromium с одним worker и собранным веб-интерфейсом коммита 4638eb87241322b287519f4e0c4b8d21dc63c146 выполнены 37 отдельных проверок. На неизменённом снимке прошли 34. Успешно проверены сравнение HGB и базовой модели по блюду, расчёты с площадкой, оба пути владельца на 390/1440px и KK/RU, история 84/112 дней, вечерняя смена, нулевые/неизвестные остатки, восстановление черновика Poster с локальным тестовым источником. Сохранены исходные отказы.
- TESTED. Исправлены три теста. Разбор прогноза ждёт появления записи в журнале, складской сценарий закрывает справку до явного утверждения, при первой загрузке заведение выбирает режим CSV в меню. В трёх новых копиях того же продукта изменялся только соответствующий spec. Все пять затронутых проверок прошли. Файлы browser-optin-cross-run-matrix-20261204.json и browser-optin-corrected-receipts-20261204.json в artifacts/verification содержат исходы по случаям, Git-идентификаторы тестов и команды повторения.
- NOT TESTED. Эти прогоны не проверяют реальные аккаунты площадок и не образуют единый прогон всех 62 проверок на одном коммите. Первые восемь подтверждений операций были получены в рабочем дереве Windows, исходный SHA для них не установлен.

## 04.12.2026 · сроки годности в большом меню

**DONE.** Отчёт по партиям, которые стоит проверить в первую очередь, получает применимые к филиалу и дате рецептуры группами. В справочном CSV строки рецепта собираются по блюду за один проход. Каждая проблемная рецептура остаётся отдельной записью, а достоверные связи соседних блюд остаются видны.

**TESTED.** На 100 синтетических блюдах с датированными рецептами число чтений SQL сократилось с 306 до 12 на SQLite и PostgreSQL 16.15. Для более ранней даты по CSV было и осталось 12. На обеих СУБД SHA-256 полных ответов на каждую дату совпали до и после изменения. В SQLite прошли 93 связанных теста, в PostgreSQL — два новых, включая меню из 1001 блюда. **NOT TESTED.** Нагрузка предприятия и клиентская задержка в сети. [Протокол и команды](../artifacts/verification/expiry-recipe-queries-20261204.json)

## 04.12.2026 · строка блюда в прогнозе на двух языках

**DONE.** В строке таблицы приготовления название блюда выделено отдельно от действия «Не выдано гостям». Браузерная проверка находит конкретное блюдо, сверяет его точечный прогноз 240 порций, читает действие с кодом блюда и проверяет переход к остаткам именно этого прогноза.

**TESTED.** В полном Windows Chrome на исходниках 4638eb8 обнаружены 641 тест: 577 прошли, 62 пропущены из-за отдельных фикстур, два завершились ошибкой, flaky 0. В обоих языках прежнее ожидание искало ячейку, доступное имя которой состояло ровно из названия блюда, хотя ячейка также содержит действие. После исправления весь файл ux_planning_flow на собранном веб-клиенте прошёл 9/9 за 16,9 с. Первоначальный отчёт сохраняет оба неуспешных исхода. [Протокол](../artifacts/verification/windows-browser-default-4638eb8-20261204.json)

## 04.12.2026 · передача сохранённого плана повару

**DONE.** В сохранённом варианте приготовления и в проверенном основании закупки появился текст для повара на KK/RU. Он включает филиал, дату, режим, предупреждение о свежести и каждую сохранённую строку с кодом и целыми порциями, включая ноль. Комментарий сотрудник добавляет отдельно. Две одноимённые позиции различаются и в печати. Неоднозначная повторная запись кода блокирует выдачу листа. Копирование выполняется только кнопкой, при отсутствии Clipboard API выделяется весь текст для ручной команды устройства.

**TESTED.** TypeScript прошёл. В установленном Chrome на собранном Vite-клиенте `production_print.spec.ts` и `procurement_production_evidence.spec.ts` дали **16/16** за 27,8 с, 0 пропусков. Данные HTTP, Clipboard и диалог печати имитировались внутри тестов. Проверены одинаковые названия при 15 и 0 порций, явный выбор комментария, отказ clipboard на ширине 390 px, неизменность API и ограничение на вариант, связанный с конкретной закупкой. **NOT TESTED.** Буфер обмена физического телефона, бумажный принтер и сторонний мессенджер.

## 04.12.2026 — PostgreSQL 16 для зарегистрированного дефицита и кассового файла Excel

DONE. Добавлен воспроизводимый HTTP-проверяющий скрипт и сохранён отчёт artifacts/verification/postgres-pos-unserved-20261204.json. Бизнес-код взят из опубликованного 4638eb87241322b287519f4e0c4b8d21dc63c146.

TESTED. В новом локальном PostgreSQL 16.15 создано семь отдельных схем. Команда python -X utf8 scripts/verify_postgres_pos_unserved.py --report <new-report.json> прошла 7/7. Uvicorn по TCP вернул 71 ответ, из них 60 успешных, один ожидаемый 403, три 409 и семь 422. Зарегистрированные семь невыданных порций и отрезок 13:30–13:55 дали 25 минут. Ноль, неизвестное значение, обратный порядок, повторное открытие и изменение подписанного времени проверены отдельно. Для UTF-16 с заголовком sep=; несовпадение разделителя или SHA оставило пустые продажи и партии. Корректный предпросмотр оставил ноль продаж. Два подтверждения с одним ключом сохранили одну продажу и одну квитанцию. Временный кластер остановлен и удалён.

NOT TESTED. Файлы конкретного предприятия, промышленный PostgreSQL и параллельная нагрузка выходят за рамки этого прогона.

## 04.12.2026 — внешняя проверка диапазона продаж на семи продуктах Штутгарта

DONE: завершена предварительно зарегистрированная проверка p10–p90 на 56 новых целевых датах одного ресторана. Уровень 80% дал 290/392 попаданий (73,98%); у ориентира по 28 дням — 326/392 (83,16%). Средняя ширина — 13,08 против 17,09 порций, средний интервальный балл — 21,65 против 24,44, до штатной коррекции было 3 пересечения. Таблицы по каждому продукту и неделе доступны в [результатах исследования](../artifacts/research/stuttgart-intervals-20261204/RESULTS_RU.md). Частные продажи и прогнозы в репозиторий не добавлены.

TESTED: в WSL за 115,717 с по протоколу f382c52 выполнены 56 ежедневных подгонок, 224 модели. Независимый пересчёт подтвердил 392 наблюдения и 16 групп. На строго прошлых 1099 записях штатный engine.forecast в точности воспроизвёл 21/21 квантиль первой даты. 5/5 тестов WSL за 3,673 с. NOT TESTED: калибровка и экономические последствия для казахстанского предприятия.

## 04.12.2026 — полный Python-набор в локальном Linux

TESTED: на опубликованном 9824358f43258939bfe621d8bf46ef134893d3c5 Ubuntu/WSL выполнил все 1176 тестов на изолированном SQLite. Ошибок, отказов, пропусков и повторов — 0. Проверен настоящий POSIX SIGTERM с завершением дочернего процесса worker. Время unittest 4125,417 с, весь запуск 4627,16 с, нормальный exit 0. [Команда, охват и подтверждение](../artifacts/verification/linux-python-suite-9824358-20261204.json).

## 04.12.2026 — полная регрессия Windows

TESTED. На снимке 90d9608 модуль unittest выполнил 1151 тест за 1461,917 с: 1150 прошли, тест настоящего POSIX SIGTERM пропущен платформой. В отдельном полном Linux-запуске этот тест прошёл. [Проверка Windows](../artifacts/verification/windows-python-suite-90d9608-20261204.json).

## 04.12.2026 — время жизни нативной сессии в Linux

TESTED. На снимке 5c8196e у штатного TypeScript NativeSession два естественных простоя длились 902,158 и 902,199 секунды. Каждый просроченный access получил 401. Три параллельных чтения восстановились после единственного refresh и записи обновлённого токена. Вторая проверка использовала новый процесс без пароля. Выход очистил состояние. Хранилище проверочного Node-клиента было в памяти родительского процесса; SecureStore на физическом телефоне требует отдельного испытания. [Протокол Linux](../artifacts/verification/native-session-expiry-linux-20261204.json).

## 04.12.2026 — чистая установка из архивного кандидата Linux

TESTED. Архив из опубликованного bc2b4c1 прошёл сверку 925 Git-объектов, CRC и внешней SHA-256; изолированный получатель распаковал его без .git и без подстановки файлов. Штатный bash scripts/start.sh --install заново поставил зависимости и вернул готовый веб-вход за 350,154 с. Через этот вход прошли логин, прогноз, две закупки, отказ без подтверждения восьми дефицитов, явное решение, безопасный повтор, аудит и CSV (23 строки). Штатная остановка освободила оба порта. [Результат сценария](../artifacts/verification/recipient-linux-bc2b4c1-20261204.json).

## 04.12.2026 — отметки времени для невыданных порций

DONE. В отчёте о невыданных порциях и в ручном плане можно раскрыть наблюдения своего блюда по датам. Время окончания и возобновления выдачи показаны по отдельности. При двух подтверждённых отметках в прямом порядке выводится число минут между ними, включая нулевой отрезок. Обратный порядок сохраняет обе отметки без длительности. Число невыданных порций задаётся сотрудником отдельно. В расчёты продаж и закупок эти сведения не входят.

TESTED. Шесть проверок HTTP/SQLite включили подписанные отметки, недопустимое время, обратный порядок, одиночные отметки, нулевой интервал и подмену только часа в закрытой смене. TypeScript прошёл. На production-сборке девять проверок Chrome подтвердили обе локали, ширину 390 px и обнаружение несогласованной длительности. Две отдельные проверки на настоящих локальных сервисах с искусственными REAL/TEST данными прошли без пропусков. Смена с двумя продажами и семью невыданными порциями дала 25 минут для 13:30–13:55. Те же отметки показаны при ручной правке 19 порций. После повторного открытия смены факт исключён.

NOT TESTED. Полная длительность отсутствия блюда, реальное число ушедших гостей и экономические результаты предприятия не измерялись.

## 04.12.2026 — сквозные проверки по собранным файлам релиза

DONE. Исполнитель браузерных сценариев принимает --production-web. Он собирает приложение Vite один раз в новую временную папку, раздаёт эти ресурсы только через loopback и подключает приватный API текущего случая. Следующий случай получает свежую базу и сервер, используя ту же сборку. Сводка записывает режим раздачи, отсутствие сборки оставляет сценарии в ожидании.

TESTED. Шесть тестов из test_private_browser_cases.py прошли, в том числе два случая с одной сборкой, независимыми рабочими папками и удалением временного результата. Отдельный настоящий запуск Vite build/preview открыл /procurement, получил readiness от локального FastAPI через тот же origin и побайтно сверил отдаваемые CSS и JavaScript с файлами сборки. Браузерные результаты для отдельных групп фиксируются в своей проверке.

## 04.12.2026 — руководство управляющему и график внешней проверки

DONE. Казахское руководство ведёт от вставки агрегатов кассы в черновик смены до решения о закупке. В русское руководство добавлены примеры пустого подсчёта, нуля и семи невыданных порций при двух продажах. Отдельно описаны локальный адаптер и зарегистрированный источник в веб-кабинете. В отчёт Штутгарта включены казахский график и переход к недельной проверке чувствительности.

TESTED. График заново построен командой `python -X utf8 scripts/plot_stuttgart_external.py` из опубликованных метрик. Визуально проверены казахские подписи, легенда и шкалы. Три значения WAPE и три MAE сверены с results.json. Обе README сохранили UTF-8 BOM.

NOT TESTED. Раздел описывает один немецкий ресторан. Данных об экономии или точности в казахстанском заведении эта выборка не содержит.

## 04.12.2026 — явный разделитель таблицы в исходной выгрузке кассы

DONE. В файле или вставленной таблице понимается первая служебная строка «sep=;», «sep=,» или табуляция. Сайт предлагает указанный разделитель, даже если расширение отличается. Выбор другого разделителя требует исправления до просмотра. Заголовки и номера ошибок отсчитываются с учётом служебной строки, а квитанция остаётся связанной со всеми исходными байтами. Одинаковые строки дают одинаковый набор операционных данных при разном хеше файла. Поддержка охватывает офлайн-адаптер, полный импорт и перенос в черновик.

TESTED. Набор test_pos*.py — 64/64 за 48,607 с. Проверены исходные UTF-16LE байты, раздельные хеши файла/текста/нормализованных строк, отказ при несовпадении, отсутствие операционных записей при просмотре и номер ошибочного блюда. Отдельно проверены семь вариантов заголовка и сохранение контрольной суммы файла в клиентской функции. Архивы XLSX и подлинная выгрузка предприятия этим прогоном не проверялись.

## 04.12.2026 — локальный запуск дожидается сайта и корректно останавливается в WSL

DONE. Стартовые скрипты ждут страницу приложения и положительный ответ базы через тот же веб-прокси, который использует браузер. Vite занимает исходный порт или возвращает ошибку. На WSL обнаружен реальный сбой остановки: отображаемое ps время запуска изменилось на четыре секунды, и прежний скрипт оставил API и worker работающими. Новый идентификатор Linux учитывает загрузку ОС и момент старта процесса относительно неё. Остановка проверяет совпадение, ждёт выхода и сообщает об оставшемся процессе.

TESTED. В отдельных распакованных копиях репетиционного ZIP с локальными версиями стартовых скриптов прошли вход, прогноз, закупка, ручное решение, аудит, CSV из 23 строк и остановка с освобождением обоих портов. Windows прошла с нуля через start.ps1 -Install за 317,769 с; WSL со сверенными установленными зависимостями за 45,363 с. Бюджет 0 дал восемь дефицитных позиций на каждой системе. До отдельного подтверждения API вернул 422, версия сохранилась. Повтор подтверждения оставил одну запись аудита. На Linux прошли четыре отдельных теста запуска/остановки, на Windows три и один платформенный пропуск. [Проверка двух систем](../artifacts/verification/local-launchers-20261204.json). NOT TESTED: macOS.

## 04.12.2026 — предварительный протокол диапазонов внешних продаж в Штутгарте

DONE: зафиксировано до обучения сравнение продуктового диапазона p10–p90 с эмпирическими рангами 3/14/26 за прошлые 28 дней. Отдельные 56 целевых дат 07.06–01.08.2015, семь продуктов, номинальное покрытие 80%, проверка исходных пересечений и интервального балла при α=0,20. [Протокол и происхождение данных](../artifacts/research/stuttgart-intervals-20261204/PREREGISTRATION_RU.md).

TESTED: сверены хеш извлечённых наблюдений, хеши четырёх продуктовых функций, календарные границы и крайние размеры обучающих выборок (903 и 1288 строк). NOT TESTED: первое обучение и показатели для этого исследования ожидают публикации протокола.

## 2026-12-04 · Воспроизводимые условия 60 браузерных сценариев

- DONE. Для 60 условно пропущенных проверок из 54 файлов исходного прогона dedd30f5 сопоставлены конкретный сценарий, условие запуска и локальная фикстура. Распределение по группам: pilot 24, operations 9, service 10, history 4, isolated 13. Для проверки двух длин истории, первого пересчёта, кодировки переноса и обеих политик данных предусмотрены дополнительные варианты. Локальный исполнитель создаёт новую SQLite, web, API и при необходимости worker, сверяет ожидаемые имена и количество результатов в новых группах. Старые сценарии получают изолированную рабочую папку и абсолютный путь к своим тестовым данным. Регистрация и искусственный источник Poster работают локально. Отчёт фиксируется после каждого завершения. Маркер --pause-file позволяет остановиться на границе сценариев.
- TESTED. В Windows Chrome прошли 8 из первых 9 реальных сценариев, 0 skipped. Пройдены планирование нагрузки и вместимости кухни, история порций, FEFO-лист кухни и склада, проверка выполнимости брони, восстановление бюджета, частичная поставка и недельное сравнение. Суммарно 1182,11 с без учёта перерыва. Проверка точности по блюду остановилась на первом входе до запуска расчётов. В отчёте сохранены все 9 исходов. Четыре новые искусственные SQLite-фикстуры отдельно проверены по источнику, составу строк и integrity_check. Python-тесты проверяют допустимую область, точные имена, варианты истории, отказ стартовать в занятой папке, сохранение результата при паузе и редакцию ошибок без значений формы.
- TODO. Повторить одну неудавшуюся проверку с новой безопасной диагностикой и пройти группы service/history/isolated на точном опубликованном коммите. Карта причин не приравнивает 60 условных пропусков к успешно выполненным тестам.
- NOT TESTED. Подключение к настоящему аккаунту Poster и порталу конкретного заведения.

## 04.12.2026 — чувствительность внешнего результата к выбору недели

DONE: дополнительный анализ восьми непересекающихся недель публичных продаж ресторана в Германии. Фиксированные прогнозы и реальные количества сохранены без переобучения. На одной и той же матрице бустинг уступил среднему за 28 дней в двух неделях и выиграл в шести. Исключение любой недели даёт выигрыш на оставшихся семи от 0,80 до 3,32 процентного пункта WAPE. [Метод, все недели и ограничения](../artifacts/research/stuttgart-external-20261204/WEEKS_RU.md).

TESTED: `python -I scripts/stuttgart_week_sensitivity.py --check` сверил восемь недель и восемь сравнений с пропуском недели. `python -X utf8 -m unittest discover -s tests -p test_stuttgart_week_sensitivity.py -v` — 3/3, включая объёмно-взвешенный знаменатель, неполную неделю и нулевые продажи. NOT TESTED: переносимость на казахстанское заведение и фактически сэкономленные деньги.

## 04.12.2026 — учтённые запросы гостей при ручном планировании порций

DONE. При редактировании плана можно открыть «Не выдано гостям» для конкретного блюда. Показаны фактические даты окна и качество наблюдений за 28 дней до даты плана, ограниченное доступным днём филиала. Запрос выполняется при открытии, различает коды 001 и 1, учитывает версию источника и текущие действующие закрытия. Сводка объясняет зарегистрированные невыданные порции и явные нули. Она не запускает пересчёт модели и не меняет введённый управляющим план.

TESTED. Прошли пять тестов SQLite API, два теста каталога, TypeScript, production-сборка и восемь браузерных проверок на собранном интерфейсе. Отдельный REAL/TEST сценарий с настоящими API и worker прошёл 1/1 за 63,3 с. После двух фактических продаж и семи невыданных порций открылась сводка выбранного блюда. Введённые управляющим 19 порций сохранились. Переоткрытие подписанной смены исключило её данные из отчёта. На русском и казахском проверены 390 px, смена блюда, поздний ответ и возврат клавиатурного фокуса.

## 04.12.2026 — исправление блюда прямо из проверки смены

DONE. В сводке перед закрытием причины сгруппированы по коду блюда. Нажатие на замечание возвращает к выбранной строке, сохраняет неотправленные значения и переносит клавиатурный фокус. Повар видит код, даже если два блюда называются одинаково. Если неизвестно, работало ли заведение, замечание ведёт к этому вопросу. Решение о закрытии и подтверждение окончания обслуживания остаются отдельным действием.

TESTED. TypeScript прошёл. В трёх модулях Chrome пройдены 23/23 проверки, в том числе на меню из 110 блюд, на русском и казахском. При поиске другого блюда и при двух одинаковых названиях переход попал в точный код; после исправления замечание исчезло, значение сохранилось при переходе к следующей ошибке. Переходы не вызывали записей API.

IN PROGRESS. В сценарий полного закрытия с реальным API и 101 блюдом добавлена проверка перехода из замечания к коду 0001. Его выполнение учитывается отдельно от этих браузерных проверок с тестовыми ответами.

## 04.12.2026 — внешний результат на опубликованных продажах семи блюд

DONE. По зафиксированному до первого расчёта протоколу 368a6478abfcd956e575ed2ddeb2a6a010a85dbc протестированы 56 последовательных однодневных прогнозов для каждого из семи продуктов ресторана Штутгарта. В 392 парах «день × продукт» продано 7 295 порций. Ошибка WAPE составила 33,53% у повтора того же дня предыдущей недели, 28,95% у среднего за 28 дней, 27,14% у градиентного бустинга Predas. Средняя абсолютная ошибка составила соответственно 6,24, 5,39 и 5,05 порции. На пяти продуктах из семи у бустинга меньше MAE. На кальмарах и креветках точнее оказалось скользящее среднее.

TESTED. Опубликованные данные Fabian Taigel сверены по DOI и SHA-256. Два полных расчёта по 56 срезам дали побайтно одинаковые прогнозы и метрики. Независимая программа сверила факт, 784 базовых прогноза и ошибки по каждому продукту. Все 6 тестов прошли также в чистой копии без сети и без файлов с фактическими продажами. На первом срезе все 21 сравниваемое значение совпало с полным путём forecast. Одна команда восстанавливает и проверяет таблицы как через DOI, так и из локального оригинала.

NOT TESTED. Экономия закупочного бюджета, фактический спрос при распроданном блюде и переносимость на предприятия Казахстана требуют других данных. В Git сохранены агрегаты, протокол, атрибуция и код воспроизведения. Таблицы с наблюдениями восстанавливаются отдельно в .cache.

## 04.12.2026 — естественное истечение мобильного сеанса

DONE. В репозитории доступна отдельная воспроизводимая проверка работы NativeSession после двух реальных 15-минутных периодов простоя.

TESTED. В локальном FastAPI создали временную организацию SYNTHETIC. За интервалы 902,014 и 902,007 секунды клиент не послал ни одного запроса. Оба раза сервер вернул 401 по истёкшему доступу, три одновременных чтения завершились после одного обновления и одной записи нового refresh-токена. Между проверками новый процесс восстановил сеанс без пароля. После обычного выхода локальное хранилище очистилось, а ранее действовавший токен вернул 401. В сохранённом отчёте только счётчики и время.

NOT TESTED. Этот прогон исполнял клиент в Node с хранилищем в памяти через IPC. SecureStore на физическом Android и восстановление после выгрузки мобильной ОС требуют проверки на устройстве.

## 04.12.2026 — квартальный отчёт о потерях кухни

DONE. Количество обращений к БД за подписями и продажами зависит от числа недель периода. В памяти одновременно находятся подтверждения одной недели. Сохранены проверка версии закрытия смены, источника, состояния подписи и сверка проданных порций с операционной записью.

TESTED. На 93 закрытых днях локального REAL/TEST филиала с одним измеряемым блюдом число запросов SELECT уменьшилось с 843 до 34. Полный ответ программы до и после совпал побайтно в каноническом JSON. На втором архиве после семи исправлений или отзывов совпали все поля, по-прежнему исключены семь дней из 93. Результаты на SQLite включают два прогона пересекающихся модулей — 33/33 и 25/25. Три целевых регрессии отдельно прошли на PostgreSQL 16.15. Размеры, SHA-256 и времена парных запусков записаны в artifacts/verification/kitchen-report-query-counts-20261204.json.

NOT TESTED. Скорость квартального отчёта в сети конкретного предприятия и при его объёмах данных.

## 04.12.2026 — изолированный браузерный стенд и проверка полного пути закупки

DONE. Локальный браузерный стенд обслуживает Vite и его WebSocket на одном выделенном для проверки порту. Это устраняет ошибку подключения клиента разработки, возникавшую после успешного решения управляющего.

TESTED. В Windows Chrome на снимке dedd30f5 из 626 обнаруженных тестов 565 прошли, 60 имели явные условия пропуска, 1 упал на ошибках консоли. Финальные документы закупки уже существовали. Диагностика нашла отклонённые запросы к шрифтам Onest из-за расположения общих зависимостей стенда и отдельную ошибку WebSocket. Шрифт поместили в штатный каталог установленного npm-пакета, без расширения разрешений Vite. При подключении слушателя на том же порту тот же сквозной тест прошёл 1/1 за 76,8 секунды. Проверены девять импортов, прогноз через worker, ручное утверждение закупки, аудит и экспорт. Отдельная проверка Upgrade показала HTTP 200 до исправления и 101 после него. Набор тестов стенда прошёл 5/5.

## 04.12.2026 — продажи в черновик смены копированием ячеек

DONE. Управляющий может скопировать заголовки и дневные итоги по блюдам из электронной таблицы и вставить их в «Закрытие дня». Сохраняются коды с начальными нулями и десятичные цены. Предпросмотр сверяет филиал, дату, единицы и контрольную сумму вставленного текста. Изменение ячеек сбрасывает сопоставление и оба подтверждения. Перенос дополняет пустые поля черновика. Продажи проводит сотрудник при отдельном закрытии смены. Построчные значения остаются в памяти страницы, в журнале есть SHA-256 текста.

TESTED. Проверка TypeScript и 2 теста контракта каталога прошли. Изолированный Chrome выполнил 21 из 21 сценария формы, включая испорченные контрольные суммы и отмену на казахском. Отдельный прогон с действующим FastAPI, SQLite и созданным REAL/TEST кабинетом прошёл 1/1 за 79,32 с. Кассовая дата другого дня была отклонена, исправление количества с 5 на 0 потребовало нового подтверждения, в черновике остались цена 1250,10 ₸ и явный ноль. Проводок продаж до подписания не возникло. Первый запуск этого сценария не дошёл до браузера из-за незавершённого параллельного изменения импорта Python. После появления функции API отдельно запущен заново с новой базой.

NOT TESTED. Нативные буферы обмена конкретных версий Excel и Google Sheets, выгрузки клиентов и связь с кассовым аккаунтом заведения.

## 04.12.2026 — план внешнего испытания на опубликованных продажах ресторана

DONE. До первого измерения зарегистрированы источник и лицензия, границы обучения, набор признаков и 392 пары «продукт × дата» для сравнения трёх точечных прогнозов. Данные Fabian Taigel охватывают один ресторан в Штутгарте. Ранжирование опирается на общие даты, WAPE и MAE наблюдаемых продаж.

TESTED. На этом шаге проверены описание автора, лицензия CC BY 4.0, даты и контрольная сумма опубликованного CSV. Из 293 столбцов в эксперимент передаются только дата и семь колонок проданных порций.

IN PROGRESS. Получение отдельных прогнозов, повторный расчёт ошибок и публикация их проверяемых результатов идут после фиксации протокола.

## 04.12.2026 — сколько заказанных порций кухня не смогла выдать

DONE. В отчёте о потерях управляющий выбирает 7, 28 или до 93 дней. По блюду и дате видны отдельно зарегистрированные случаи, измеренный ноль, известные невыданные порции и случаи без подсчёта. Из отчёта открывается исходная смена. В итог входят действующие подписанные факты своего филиала и источника. Переоткрытая смена выпадает до новой подписи. Сумма относится только к зафиксированным порциям и не прибавляется к продажам.

TESTED. На локальном SQLite прошли 8 из 8 проверок отчёта и ввода порций, на PostgreSQL 16.15 прошли 4 из 4 проверок отчёта. Для шести случаев три измерения (в том числе два нуля) дали семь порций, три наблюдения остались неизвестными. Проверены границы дат, источник, роль, филиал, исправление дня, неполная старая запись и количество запросов при расширении периода. Прошли TypeScript, четыре браузерных проверки и один сквозной сценарий Chrome с настоящим локальным API и новой базой REAL/TEST: запись 2 продаж и 7 пропущенных порций, подпись, отчёт и возврат к правильной дате.

NOT TESTED. Полноту ручного подсчёта гостевых обращений может установить только смена заведения.

## 2026-12-04 — Покрытие и цена расширения прогнозных интервалов

- DONE. Выполнено сравнение по заранее опубликованному протоколу `e0f03be`. Во всех 8 064 оцениваемых случаях используются одинаковые продажи, блюда и даты для трёх вариантов. Опубликованы полные исходные границы, итоговые метрики, размеры поправок, рисунок, ограничения и команды воспроизведения.
- TESTED. Два полных запуска дали побайтово одинаковые прогнозы, поправки и числа в таблице результатов. Независимая проверка на Decimal по исходным продажам подтвердила 10 080 строк с учётом разогрева, 312 порядковых статистик, 132 группы метрик и даты 30 обучений. Целевые 4/4 теста, включая намеренное изменение поправки с повторным пересчётом SHA.
- Результат. Поправка из предыдущего блока того же филиала подняла покрытие с 76,81% до 80,43% на исходном меню и с 77,65% до 80,06% на казахстанском. Средний интервальный балл, учитывающий ширину, на первом изменился на −0,082, на втором на +0,065. Оба набора синтетические. Производственные границы прогноза и закупка не менялись.

## 2026-12-04 — Протокол проверки границ прогноза до эксперимента

- IN PROGRESS. Определены заранее два синтетических набора, исходные хеши, пять временных блоков, три варианта границ и основной критерий — средний интервальный балл с учётом ширины и промахов. Первый блок используется только для калибровки. Все методы будут сравнены ровно на тех же 4 032 наблюдениях в каждом наборе. В этом коммите результатов нового сравнения ещё нет.

## 2026-12-04 — Реальное учение pg_dump и pg_restore с подтверждённой закупкой

- TESTED. PostgreSQL, pg_dump и pg_restore 16.15. В отдельном кластере через HTTP и worker созданы прогноз, закупка с явным утверждением, связанная накладная на 2,50 кг по 152,25 ₸/кг, пересчёт и закрытая смена на 15 порций. В новой базе после `pg_restore --exit-on-error` совпали 14/14 проверок, включая утверждённый CSV, две задачи, девять выгрузок, один заказ и цену. Проверка другой восстановленной базы после намеренного удаления единственной записи цены дала код 1, остальные 13 сравнений прошли. Агрегаты и контрольные суммы — в `artifacts/verification/dated-postgres-restore-20261204.json`.
- NOT TESTED. Данные организации были созданы для учения. Проверка на сервере предприятия потребует предоставленного им тестового контура.

## 2026-12-04 — Сколько порций запросили и так и не получили

- DONE. При закрытии смены сотрудник может указать количество запрошенных порций, которые остались невыданными после того, как блюдо закончилось. Ноль и «не считали» отображаются отдельно. Пополненные и выданные до конца смены порции исключаются по смыслу записи. Введённое число хранится в версии смены и видно в архиве. Продажи и прогноз по-прежнему используют наблюдаемые `units_sold`.
- TESTED. Через настоящий HTTP на новой SQLite REAL/TEST-филиала записаны 2 проданные порции и 7 невыданных. После разрешённого переоткрытия исправление 7 → 0 сохранило первоначальный снимок с 7, прежний SHA продаж и ровно 2 продажи. На соседнюю дату счётчик не перенёсся. Новый штатный живой браузерный сценарий `verify_pilot_browser.py --case day_close_unserved --channel chrome` прошёл за 38,59 с; дополнительно 6/6 браузерных тестов формы, оба языка, четыре целевых теста API и TypeScript.
- TESTED. Расширенный запуск восьми модулей API и каталога браузерных сценариев прошёл 65/65. Новый штатный набор содержит 21 группу и 24 различных живых сценария.
- NOT TESTED. Точность ручного подсчёта посетителей на предприятии. Эта запись не оценивает всех потенциальных покупателей и не является денежной оценкой потерь.

## 2026-12-04 — Автономный APK и два настоящих запуска на эмуляторе Android 7

- DONE. Локальные ARM64 (24 137 237 байт) и x86_64 (24 425 683 байта) APK собраны из `d833a076065793f946d661b0a578f69dbd4536e5` с одинаковым встроенным Hermes. Проверены CRC, контрольные суммы, подпись v2, идентификатор `kz.asboljam.demo.preview` и политика USB loopback. Сборки, SHA256SUMS и машинные отчёты — в `releases/2026-12-04-preview-usb`.
- TESTED. На двух отдельных чистых Android API 24 x86_64 форма входа на казахском отобразилась до подключения к API, Metro не запускался. В DEMO подтверждены обзор филиала, склад на 01.01.2026 и восстановление сессии после перезапуска. В REAL/TEST подтверждены профиль с датой 04.12.2026, инструкция об операциях в веб-версии и фактическое восстановление. Отдельный запрос к складу вернул ожидаемый ответ 403. Идентификационные данные в опубликованные свидетельства не включены.
- NOT TESTED. Установка на физическом ARM64-телефоне, внешний HTTPS, iOS, распространение через магазины и рабочий аккаунт предприятия.

## 2026-12-04 — Независимая сверка 72 синтетических сценариев закупки

- DONE. Скрипт на стандартной библиотеке Python пересчитывает физические потребности, применение выхода, доступные партии, фасовку, цену, ограничения и дефициты из исходных таблиц и опубликованного прогноза. Каждая строка четырёх CSV сверяется с документом расчёта. Команды и контрольные суммы входов — в `artifacts/verification/research-procurement-20261204.json`.
- TESTED. На опубликованных исходниках `90d9608` полностью повторён `scripts/run_research.py` для `data/raw` и `data/kz` в отдельных каталогах. Проверены 18 прогнозов, 72 плана, 864 строки потребности и 485 строк заказа. На исходном наборе значения 9 строк метрик, 108 прогнозов по блюдам, 36 сводок сценариев, 360 строк сырья и 308 заказанных позиций совпали с октябрьскими артефактами. В сравнении сводок отдельно исключены время исполнения и технический хеш входов. В каждой свежей сводке хеш входов проверен на совпадение с её документом. `python -X utf8 -m unittest tests.test_research_procurement_audit -v`: 4/4.
- NOT TESTED. Эта сверка проверяет выполнимость и суммы заказов. Физическое наличие товаров, экономия предприятия и глобальная оптимальность каждого решения требуют других данных и проверок.

## 2026-12-04 — Восстановление склада, фактических цен и закрытой смены

- DONE. `scripts/verify_restore.py --business-date YYYY-MM-DD` сравнивает через два API закрытие смены, полный журнал склада, все принятые пересчёты, цены из документов по выбранную дату и реестр заказов за 28 дней. Добавлена проверка всех страниц списка филиалов и принадлежности допустимых записей аудита оператору учения. Итоговый отчёт содержит счётчики и результаты сравнения.
- TESTED. На отдельном REAL/TEST филиале в SQLite через HTTP записаны приход по накладной по 152,25 ₸, принятый пересчёт и закрытая смена с 15 продажами. Онлайн-копия → восстановление → вход через второй API: 15/15 проверок, 9 CSV, один приход, одна строка фактической цены, один пересчёт и одна закрытая смена. Цену в отдельной контрольной копии изменили на 153,25 ₸ при том же количестве строк. Повторная проверка правильно завершилась кодом 1 единственно из-за несовпадения операционных данных. `python -X utf8 -m unittest tests.test_restore_workflows tests.test_backup -v`: 9/9.
- NOT TESTED. В этом учении не было утверждённого заказа. Данные и оператор созданы только для проверки.

## 2026-12-04 — Архив розничных цен БНС на экране экономики меню

- DONE. KK/RU-панель экономики меню показывает состав условной корзины, цену единицы, опубликованный на выбранную дату месяц, сравнение с предыдущим выпуском и ссылку на подлинную таблицу. Источник — зафиксированные официальные цены Кызылорды за 2025 год. Открытие панели и изменение даты работают локально. Собственные цены прихода и расчёт закупок филиала сохраняют свои источники.
- TESTED. TypeScript и 4/4 Chromium-сценария в размере 390 × 844. Проверены открытие с клавиатуры, русский и казахский месяцы, значения 9 862 и 9 894 ₸ на границе публикации, единицы яиц и масла, дата до первого выпуска и пустая дата, доступность при ошибке расчёта меню и отсутствие сетевых запросов из панели. Первый проход выявил ошибку системной локализации казахских месяцев; исправлена и перепроверена на том же браузере.

## 2026-12-04 — Ручной ввод с телефона и видимость источника данных

- DONE. Заголовок ручного ввода филиала и ингредиентов соответствует действию. При проверке, ошибке, сохранении и восстановлении связи результат получает фокус и виден между фиксированными панелями. Отдельное подтверждение сохраняется, открытая пользователем навигация сохраняет фокус.
- TESTED. В Chromium на 390 × 844 прошли все 4 сценария `tests/e2e/manual_import_focus.spec.ts` (13,4 с). Повторная проверка статуса не отправила вторую команду сохранения. Для меток DEMO и TEST на экране «Сегодня» контраст измерен по вычисленным цветам, 4,80:1. Проверен снимок результата ручного ввода на синтетическом примере.
- NOT TESTED. Физические экранные дикторы VoiceOver и TalkBack.

## 2026-12-04 — Безопасное сообщение об ошибке адреса мобильного API

- DONE. Неверный URL в `build_android_preview.py` завершает сборку до создания каталога. Сообщение указывает разрешённый формат адреса и скрывает исходный аргумент, в котором оператор мог случайно передать реквизиты.
- TESTED. `python -X utf8 -m unittest tests.test_android_preview -v` прошёл 5/5. Проверены код выхода CLI, отсутствие контрольного маркера в обоих потоках вывода, допустимые адреса USB/HTTPS, состав Hermes-пакета и отдельный идентификатор приложения.

## 2026-12-04 — Кызылорда: официальные цены и дата публикации

- DONE. Для пяти продуктов в городе Кызылорде сохранены 60 розничных цен за 2025 год, ссылки на 12 оригинальных таблиц БНС, их SHA-256 и даты выхода. Фиксированные количества дают оценку корзины, ставки поставщиков берутся из собственных документов филиала.
- TESTED. `python -X utf8 scripts/kz_retail_basket.py --download --cache .cache/kz-bns-retail-2025-fresh --as-of 2026-01-09` сверил все оригиналы, даты, город, позиции и единицы. Независимая проверка `--verify-workbooks --as-of 2026-01-01` прошла из кэша. `python -X utf8 -m unittest tests.test_kz_retail_basket -v` прошёл 5/5. На 1 января по ноябрьскому выпуску корзина стоила 9 862 ₸; 9 января стал доступен декабрьский выпуск с оценкой 9 894 ₸.
- NOT TESTED. Этот исторический розничный ряд не измеряет экономию, оптовые закупки или продажи конкретной столовой.

## 04.12.2026 — обновлена передача локальной пилотной версии

DONE. В начале README появился маршрут управляющего: подготовка справочников, план порций, проверка сырья, решение о закупке и оценка потерь. PROGRESS.md, CLOUD_HANDOFF.md и FINAL_REPORT.md переходят к текущей ветке, воспроизводимым примерам и проверенным ограничениям. Инструкция установки мобильного preview уточняет разницу режимов доступа к кабинету.

TESTED. Документированы пройденные сквозные примеры: новый администратор и его первый филиал, сохранение массы/объёма и выхода в рецепте, архивное меню, стоимость ошибок прогнозирования, три изолированных сценария Chromium на Linux. Статусы проверок и соответствующие исходники доступны в подробном журнале.

IN PROGRESS. Совместный прогон расширенного набора, свежая итоговая упаковка и автономный мобильный preview отслеживаются далее.

## 04.12.2026 — воспроизводимый локальный маршрут приёмки для 20 групп REAL/TEST

DONE. Каталог scripts/verify_pilot_browser.py регистрирует 20 групп из 23 именованных браузерных сценариев. В том числе приложение для первого филиала, состав меню и ингредиенты, касса, закрытие смены, движения продуктов и сверка расчётов. Навигация к цене проверяется в четырёх заранее перечисленных сочетаниях языка и ширины. Используются только одноразовые искусственные организации и локальные сервисы. Генератор отмечает конкретные пропуски и реальные успешные тесты в JSON.

TESTED. Каталоги при запуске скриптом и модулем совпадают. 6/6 unit-тестов проверили ожидаемые исходы, защиту от ложного PASS при пропуске, повторе, потере строки и ошибке процесса. По отдельности на реальной связке сервисов уже проходили сценарии первого филиала, меню, ингредиентов и закупки.

IN PROGRESS. Проверка полной матрицы одним запуском на фиксированной ревизии ожидает окна по памяти. Тесты с исключительно SYNTHETIC фикстурами учитываются отдельно.

## 04.12.2026 — исправлена нативная сборка Expo при длинном пути Windows

DONE. Генератор внутреннего preview размещает промежуточный каталог CMake рядом с корнем сборки. Для компилятора и линкера назначена очередь Ninja глубины один. Ключ --work-root доступен для длинных путей. Параметры относятся к временно сгенерированному preview Android-проекту.

TESTED. Исходная сборка на Windows прервалась в Ninja на пути объекта длиной 385 символов. В проверенном временном проекте путь сократился до 247, а ранее падавшая задача :app:buildCMakeRelWithDebInfo[arm64-v8a] завершилась успешно. Отдельно сгенерированные rules.ninja/build.ninja подтвердили очередь глубины 1. Четыре узких теста helper прошли, staged diff и штатная проверка секретов чисты.

IN PROGRESS. Нужны полные сборки обеих архитектур, проверка встроенного JS и экранов в эмуляторе.

## 04.12.2026 — от пустого кабинета до первой смены без CSV

DONE. В пустом настроенном кабинете администратор может указать название первого филиала вручную. Для REAL код сверяется с веткой зарегистрированного источника. Предпросмотр сам не выдаёт доступа. После явного подтверждения импортёр выдаёт существующее право администратору; кнопка «Ввести меню» появляется после проверки сессии и настроек именно этого филиала. Существующая загрузка CSV сохранена.

TESTED. В Chrome на 390 px: новый искусственный REAL/TEST кабинет, исходно ноль филиалов и пустой список прав. На этапе preview доступ ещё пуст. После commit в сессии появился один филиал, затем администратор добавил манты с кодом 001 и ценой 1750 ₸ и открыл первую смену. Продаж ноль, значение продажи блюда не заполнено. Команда: `python scripts/verify_pilot_browser.py --case first_branch_entry --channel chrome`, один тест прошёл за 20,93 с. Дополнительно 14/14 mock-проверок первого филиала и прежнего onboarding, включая смену версии источника и два языка. Проверка TypeScript прошла.

NOT TESTED. Первичное оформление полномочий реального заведения и фактическое подключение кассы.

## 04.12.2026 — на телефоне видны источник и рабочая дата филиала

DONE. Ранее Android показывал всем пользователям SYNTHETIC и 01.01.2026, в том числе при входе в REAL/TEST. Клиент теперь сверяет /settings филиала и его организацию, показывает DEMO/TEST/PILOT по серверу и отдельное состояние при неподтверждённом источнике. В REAL native доступен профиль с направлением в веб-кабинет; операционные маршруты сохраняют серверное ограничение. Учебный склад выбирает точную дату подтверждённого пересчёта и не смешивает страницы разных дат. Для утверждения учебной закупки нужны актуальные данные. Ответ старого запроса не заменяет содержимое другой открытой карточки.

TESTED. Native typecheck и 17/17 тестов, включая сессии, даты и режимы филиала, пагинацию и условия решения. Дополнительно настоящий Bearer-вход в два одноразовых API-кабинета и сверка полученных JSON с исполненным JS клиента. SYNTHETIC/DEMO → 01.01.2026 и строки пересчёта на эту дату. Искусственный REAL/TEST → рабочая дата 04.12.2026. Для REAL прямой запрос к складу дал ожидаемый 403 NATIVE_REAL_UNSUPPORTED; мобильный код больше его не запрашивает.

IN PROGRESS. Новую нативную сборку проверяем отдельно в эмуляторе. Реальный бизнес и физический телефон не использованы.

## 04.12.2026 — публичная атрибуция источника при импорте

DONE. Предпросмотр, список и детали импорта получают публичные поля настроенного источника. Внутренняя ссылка на основание разрешения остаётся в сохранённом доказательстве для проверки происхождения и последующих исправлений. До этого сериализатор передавал её клиенту в составе JSON. Вывод в веб-форме не требуется.

TESTED. 34/34 SQLite-проверки HTTP импорта, его транзакций и POS: исходное расхождение воспроизведено на искусственном значении. Проверены manager и analyst, публичные параметры на /settings, сохранение полных внутренних данных и корректная обработка смены внутреннего основания.

NOT TESTED. Реальные поставщики данных и внешние учётные записи.

## 04.12.2026 — измерен вклад прямых лагов продаж при фиксированной истории

DONE. После публикации протокола 74428a8 проведено 1008 точечных обучений абляций и две контрольные проверки полной модели. На 4032 синтетических парах и 129837 проданных порциях WAPE: full 26,1401%, без lag_1 25,9960%, без lag_7 26,1348%, без обоих 26,0593%. При исключении вчерашних продаж у шести из 12 блюд ошибка выросла. Для блюда 2 ошибка WAPE улучшилась, а среднее занижение ухудшилось с −1,9130 до −2,1451 порции. Штатная производственная модель сохраняет зарегистрированный набор признаков. Все 4 квартала и 12 блюд опубликованы с наблюдаемыми продажами и направлением ошибки.

TESTED. Независимая проверка источника и всех 4032 строк, 340 полей на 68 сводках; 8 независимых рефитов из сырых продаж для двух заранее указанных дней совпали с матрицей по всем 96 точкам. 4/4 узких теста протокола и обнаружения изменённых данных, 88 чисел в печатных таблицах сверены с CSV. SHA256 распакованной матрицы 5a87a2160b52b6f94d30cb91efd44095bbac9aa4888bbaede5ee9d5b0e723d09. Повтор: `python scripts/verify_direct_lag_ablation.py artifacts/research/direct-lag-ablation-20261204/results --refit`.

NOT TESTED. Внешнее заведение, скрытый спрос при распродаже и причинный экономический эффект.

## 04.12.2026 — сырьё и выход после обработки можно задать без файла

DONE. Администратор открывает «Данные» → «Справочники и первая загрузка» → «Добавить ингредиенты вручную». Единицы kg/L ведутся раздельно, цену и вместимость нужно ввести для выбранной единицы. Выход пользователь указывает в процентах; доля для расчёта фиксируется точной десятичной строкой. Ручной ввод справочника не создаёт складские партии или документ поставщика. После явного сохранения доступен переход к рецептам.

TESTED. Изолированная REAL/TEST база, настоящий Chrome 390 px, обычный вход администратора. Справочную цену 245,50 ₸/кг, 80% выхода и 12,75 кг вместимости сохранили для кода 00081; второй код 00082 сохранил литры, 810,25 ₸/л и 100% выхода. Перед подтверждением каталог не изменился, после появились две позиции, остатки остались прежними. Тот же API в предпросмотре рецепта сохранил точные доли 0.8/1, единицы kg/L и нетто 0.08/0.01. Доступно через `python scripts/verify_pilot_browser.py --channel chrome --case manual_ingredient_entry`. 9/9 дополнительных браузерных проверок редакторов с подставным API, TypeScript прошёл. Три сквозных сценария предыдущего dc62941 также прошли на локальной Ubuntu/Chromium: меню, сроки поставщиков с worker, сравнение поправки шефа. На Linux сборка web и сверка OpenAPI/генераторов прошли.

NOT TESTED. Фактические поставки, физический телефон и промышленное развёртывание.

## 04.12.2026 — внутренняя Android-сборка со встроенным интерфейсом

DONE. Появилась воспроизводимая команда сборки Predas Preview для внутренней проверки: отдельный ID пакета, встроенный Hermes, локальная Android Debug-подпись, фиксированный USB-loopback через adb reverse или явно настроенный HTTPS API. Android-проект создаётся во временной директории из проверенных Git-объектов. Параметры обычной development-сборки сохранены. Инструкция: apps/mobile/ANDROID_PREVIEW.md.

TESTED. 4/4 быстрых проверки правил URL, изоляции сборки и упакованных ресурсов. Отдельно ранее собран обычный debug APK arm64 из 4acb8ee: имя Predas, 59 830 847 байт, Android Debug v2, CRC всех 1273 членов, SHA-256 00b9581399b4c9b3c409a9ed12f50718e4f1f1b3771259871b724486511dab0a. Этому debug APK для интерфейса нужен Metro.

IN PROGRESS. Запуск нового preview-конвейера, проверка APK двух архитектур и запуска в эмуляторе. Доступ к физическому телефону и production-подписи в этот этап не входит.

## 04.12.2026 — до вычисления зарегистрирован эксперимент по двум лагам модели

DONE. Протокол SHA-256 38a8586f2c18b383961ce5cb755913b7a5b9a66ec124155419a02eea633c4feb фиксирует четыре комбинации наличия признаков «продажи вчера» и «продажи неделю назад». Во всех вариантах одинаковые 168 дней истории, 4 квартальных окна 2025 года и 4032 искусственных наблюдения. Исходные прогнозы полной модели берутся из ранее опубликованной матрицы. Предусмотрены смещение «прогноз минус наблюдаемые продажи», абсолютная ошибка, WAPE и сопоставление по кварталам и блюдам. Результаты заранее неизвестны.

TESTED. 3 быстрые проверки до обучения: состав признаков, неизменность входа при подмене текущих/будущих фактов и вне окна истории, агрегирование парных ошибок и пустой знаменатель.

IN PROGRESS. Вычислительный запуск, независимая сверка и публикация результатов следуют после этого коммита. На рабочий выбор модели протокол не влияет.

## 04.12.2026 — администратор вводит меню с телефона без подготовки CSV

DONE. В «Данных» появился ручной ввод меню. Код сохраняется строкой, цена допускает десятичную запятую и ноль. Администратор явно проверяет и сохраняет строки, а затем может перейти к вводу фактов смены. Повтор кода останавливается до отправки. Предпросмотр использует существующий валидатор импорта, его источник и атомарное подтверждение; редактирование отзывает устаревшее превью. Продажи и остатки при добавлении блюда не создаются.

TESTED. Chrome на отдельной REAL/TEST базе, окно 390 px, настоящий вход администратора: блюдо 00017 с двуязычным названием с кавычками и запятой по 1590,50 ₸ и 00018 с нулевой ценой. Предпросмотр сохранил прежний каталог, подтверждение добавило две строки, история продаж осталась пустой. Ввод доступен в следующей смене, отмена перехода сохранила черновик. Дополнительно 20/20 Chrome-сценариев с подставным API: 4 о меню и ролях, 12 о пересчёте остатков, 4 о закрытии смены, включая архив без установленного состава. Реальный браузерный тест доступен через `python scripts/verify_pilot_browser.py --case manual_menu_entry --channel chrome`.

NOT TESTED. Реальное заведение и физический телефон; REAL/TEST данные искусственные.

## 04.12.2026 — дробный дефицит в русской и казахской версиях закупки

DONE. В Chrome с ограниченным набором локалей количество могло отображаться «2.75» вместо ожидаемого «2,75». Вывод дефицита теперь одинаково сохраняет десятичную запятую и точность для руководителя на телефоне.

TESTED. `procurement_lead_times.spec.ts` 4/4, включая ширину 390 px, переход через границу года и отбрасывание ответа при смене филиала. 19/19 соседних браузерных проверок вместимости меню и восстановления бюджета. Сквозной `scripts/verify_pilot_browser.py --case procurement_lead_times --channel chrome` прошёл на отдельной искусственной REAL/TEST базе с работающим worker. Отдельная сборка веб-клиента из точного staged snapshot функциональности bcec460 прошла.

## 04.12.2026 — получатель может проверить исходный ZIP локально

DONE. Команда `python scripts/package_release.py --verify-only PATH --expected-sha256 DIGEST` читает архив без распаковки и сверяет CRC, размер и SHA-256 каждого файла, полный перечень файлов и описание происхождения. Внешняя контрольная сумма опциональна и имеет отдельный статус. При сборке сохраняются все раскрытые файлы примера Бауырдақ. Их проверенная историческая ZIP-копия явно указана как исключённый дубль. Новые вложенные архивы автоматически не допускаются.

TESTED. 16/16 проверок упаковки, включая запуск скопированного скрипта из пустой папки без Git в PATH. Для 11 прежних выпусков реально совпали контрольные суммы из соседних файлов, манифесты, размеры, CRC и хэши членов. Все 11 исходных файлов дубликата Бауырдақ соответствуют раскрытым файлам с учётом переводов строк. PostgreSQL 16.15 также прошёл все 6 изолированных сценариев исторического состава смены из 3c482a5.

NOT TESTED в этом коммите. Упаковка итогового набора текущих изменений будет зафиксирована после регрессии.

## 04.12.2026 — крайний день заказа для дефицитного ингредиента

DONE. Из деталей сохранённого плана управляющий может открыть список поставщиков, для которых требовался более ранний заказ. Для каждого подходящего архивного предложения сервис вычитает срок поставки в календарных днях из целевой даты. Показаны только фактические дефициты сверх допуска расчёта, с единицами и точным отображением малых ненулевых количеств. Отсутствие архива и отсутствие подходящих предложений различаются. Открытие отчёта ничего не записывает в закупку. Расчёт допустимых поставок в тот же день и явное утверждение человеком сохраняют свои условия.

TESTED. 13 тематических SQLite-проверок, включая существующую проверку ограничений вместимости; 5 разных сценариев с локальным PostgreSQL 16.15. Проверены сохранённая версия, ограничения доступа, два источника спроса, p50 и стресс-вариант, отсутствующие и противоречивые исходные данные. Значение max_packs=0 исключает предложение. Проверки использовали искусственные данные.

IN PROGRESS. Добавлены отдельные браузерные сценарии для мобильной компоновки и запуска через очередь на свежей REAL/TEST базе; их результаты регистрируются отдельно.

## 04.12.2026 — архив закрытой смены сохраняет состав меню на дату закрытия

DONE. Подтверждённая рабочая смена использует сохранённые строки, включая «не предлагалось». День без обслуживания использует сохранённые нулевые факты из подтверждения или квитанции закрытия той же версии. Если исторический состав определить нельзя, интерфейс показывает неизвестное количество. При переоткрытии снова доступно текущее меню. Чтение архива использует единый снимок базы.

TESTED. На SQLite воспроизведено: два блюда закрыты, затем добавлено третье. До исправления подписанная смена отображалась как неполная. После исправления 6 новых проверок архива, 22 проверки REAL-финализации и 1 существующая проверка закрытия заведения в SYNTHETIC прошли (29 всего). Включены конкурентное переоткрытие, отсутствующая карточка, подтверждённые нули старой версии и невозможность восстановления первоначального списка.

NOT TESTED в этой проверке. Отдельный прогон экрана в браузере и архивные сценарии PostgreSQL ожидают завершения локальной Android-сборки. При отсутствии исторической карточки сохраняется идентификатор блюда. Историческое название из более поздней справочной записи система подтвердить не может.

## 2026-12-04 · Сколько сырья в тенге пришлось на каждую причину списания

- DONE. Расшифровка использует измеренные порции, действовавшую в этот день версию рецепта и цены проведённых поступлений. Видны полная стоимость, известная часть частичной оценки и объём порций без оценки. Известный ноль сохраняется. Полные и частичные суммы отдельно распределяются по причинам с сохранением итогов до тиына, без потери точности в промежуточных шагах. Доход и экономия не оцениваются.
- FIXED. На двух независимых соединениях воспроизведён несогласованный отчёт: между чтением закрытых порций и закупочных цен эту смену повторно открыли для исправления и сторнировали единственную накладную. Ранее возникало сочетание старых порций и исчезнувшей стоимости. Все запросы отчётов кухни теперь используют единый снимок. В запросе, начатом до исправления, осталось 10,00 ₸ и две порции, следующий запрос сообщил об открытой смене.
- TESTED. SQLite: 42/42 по кухням, сравнению дней, оценке и распределению, включая конфликт выше, частичную стоимость и одинаковые дробные остатки в разном порядке. PostgreSQL 16.15: 3/3 с настоящими HTTP и отдельными схемами, включая параллельную коррекцию. Chrome: 2 проверки RU/KK, неполноты, нуля, старого формата и мобильного 390px; 1 отдельный SYNTHETIC сквозной сценарий API/SQLite — 1+1 порция по разным причинам дала 150,00 + 150,00 = 300,00 ₸, с одним документом поступления.
- NOT TESTED. Стоимость действительных потерь на предприятии и причинный эффект от их сокращения.

## 2026-12-04 · Устойчивость сравнения длины истории на календарных блоках

- DONE. В опубликованных 4 032 прогнозах отдельно исключили каждый из 16 семидневных блоков и каждый из четырёх 28-дневных квартальных holdout. Все филиалы и блюда одной даты остаются вместе. Для каждого исключения WAPE пересчитана на оставшейся общей сумме продаж. Таблица содержит даты, оставшиеся случаи и знаменатели.
- TESTED. Проверяющий скрипт сверил отчёт с неизменяемым опубликованным хэшем и исходной матрицей без переобучения. Пять тестов, в том числе неодинаковые знаменатели, нарушенная парность и подмена данных вместе с их собственным манифестом. При сравнении HGB168 с HGB84 разница (168 минус 84) составляла от −0,751896 до −0,597863 п.п. по недельным исключениям, от −0,885949 до −0,529715 по квартальным. Ни при одном из 20 исключений знак не изменился ни относительно HGB84, ни относительно среднего за 28 дней.
- NOT TESTED. Оценка вероятности такого результата на новых предприятиях или в новом году.

## 2026-12-04 · Гарантированный дефицит смены при неполных нормах

- DONE. Управляющий видит минимально доказуемую нехватку персонала и минут, даже пока для части блюд неизвестны нормы. Когда доступное время равно уже рассчитанной загрузке, достаточность смены остаётся неизвестной. Проверенные исходные значения старых и новых листов читаются с точностью до одной сотой. Даты, архивы и исходные подписи сохраняются.
- TESTED. Четыре проверки вместимости и одна штатного API/SQLite, 5/5. Шесть сценариев Chrome, включая SQLite с worker, сохранение и архив на KK/RU. При 37,50 известных и 30 доступных человеко-минутах показано не менее 2 поваров и 7,50 чел.-мин дефицита. При 30,01 и 30,00 отображается дефицит 0,01. При равенстве или нулевой известной работе запас не объявлен.
- NOT TESTED. Реальные нормы выработки заведения и фактическое расписание людей.

## 2026-12-04 · Одна команда для шести отдельных сквозных сценариев пилота

- DONE. Локальная команда создаёт одноразовую базу и учётную запись для каждого сценария, выделяет loopback-порт, запускает API/web/необходимый worker и считает пропуск ошибкой. Опциональный отчёт содержит статус и длительность. Временные логин, база и файлы Playwright удаляются по завершении.
- TESTED. Windows, настоящий Chrome: python scripts/verify_pilot_browser.py --channel chrome, 6/6, пропусков 0. Проверены связка поставщик–номер накладной, вставка табличной накладной, поправка порций с worker, сравнение поставщиков, фудкост и раздельные причины списания. 4/4 проверки самой команды на Windows и 4/4 под Ubuntu WSL, включая завершение собственного дочернего процесса и сохранение соседнего. Контрольный отчёт штатно не содержит учётных данных.
- NOT TESTED. Полный браузерный прогон под Linux: в проверенном WSL-окружении отсутствовали Linux Node/браузер и Python-пакеты приложения.

## 2026-12-04 · Два маршрута управляющего от «Сегодня» до решения по ценам

- DONE. На странице «Закупки → Поставщики и цены» можно открыть сравнение реальных закупок по филиалу и дате даже при пустом прайс-листе. При переключении прайса на цены приёмок на экране стоимости рецептов сохраняются открытая форма и введённый процент фудкоста. Значения, рассчитанные по старой базе цен, убираются до явного пересчёта. Смена филиала сбрасывает параметры.
- TESTED. Оба прежних затруднения воспроизведены в настоящем Chrome + API на тестовом филиале REAL/TEST. После исправления 4/4 маршрута от входа через «Сегодня» кликами, обе локали RU/KK, ширина 390 и 1440. Видны приёмки 1700 и 2200 ₸/кг, сохранение цели 12,50% и пересчёт на новом основании. Дополнительно 1/1 прежний сквозной сценарий прайс → приёмка → сторно; 17 прежних + 3 новых браузерных проверки с API-моками, включая запоздавший ответ и защиту незакрытой формы.
- NOT TESTED. Удобство навигации для сотрудников предприятия без предварительного знакомства.

## 2026-12-04 · Проверка сохранности записей при обновлении исторических баз

- DONE. Общий прогон на 3195996 обнаружил, что тесты версий 0006–0012 выбирали все известные ORM таблицы за вычетом вручную перечисленных будущих. Таблица 0024 попадала в запрос к старой базе, или только во второй снимок при отложенном импорте модели. Повтор одного сценария отдельно подтвердил расхождение. Тесты теперь явно выбирают таблицы, существовавшие в исходной версии, и сравнивают каждую строку до и после обновления. Проверка свежей схемы сопоставляет полученные таблицы со всеми моделями и журналом миграций.
- TESTED. 56/56 SQLite для девяти наборов миграций, включая сохранение данных, откат частично применённого обновления, запрет присваивания неизвестной таблицы и параллельные запуски. Данные продукта и миграция 0024 не менялись.

## 2026-12-04 · Измеренные причины списания в закрытии смены

- DONE. Повар указывает общее измеренное списание и при необходимости распределяет его по нескольким причинам. Черновик поддерживает частичный ввод. При закрытии нельзя повторять причину, превышать общий итог, оставлять необъяснённую причину «Другое» или совмещать две формы учёта. Учтённая стоимость и число блюд за день не удваиваются.
- TESTED. 38 разных тестов на SQLite и 3 на PostgreSQL 16.15, включая контроль сумм, совместимость старых подписей, отклонение устаревшего переноса продаж, повторное открытие дня и оценку стоимости. В Chrome прошли 20 прежних проверок кухни и печати и отдельный новый сценарий преобразования форм и сохранения пояснения. Настоящие API + Chrome на тестовом филиале: 13 приготовлено, 8 продано, 5 списано (2 качество + 3 перепроизводство). Сохранение черновика, восстановление после перезагрузки, исправление неполной суммы и подтверждение закрытия. В отчёте 5 порций, 1 блюдо-день.
- NOT TESTED. Достоверность причин, введённых сотрудниками реальной кухни.

## 2026-12-04 · Закрытие смены с большим меню на телефоне

- DONE. Поиск по названию и идентификатору, счётчик требующих заполнения блюд и переход к следующему такому блюду в форме закрытия. Строка остаётся доступной, пока оператор её редактирует, даже если в это время она стала полной. Проверка всего меню, явный выбор статуса, сохранение черновика и подтверждение закрытия оставлены в общем процессе.
- TESTED. Пять новых и 14 прежних браузерных проверок, включая последовательные касания строк, обе локали, фильтрацию и ошибки вне результатов поиска. В отдельном Chrome + API/SQLite на тестовом филиале REAL/TEST 101 блюдо: 99 явно отмечены как отсутствующие в меню, двум присвоены продажи 0 и 2. Два сохранения черновика и одно подтверждение закрытия через интерфейс. Складских движений не создано.
- NOT TESTED. Время заполнения меню персоналом реального заведения и работа на физическом телефоне.

## 2026-12-04 · Сколько истории нужно прогнозу следующего дня

- DONE. Опубликованы протокол, парные прогнозы, отчёт и независимый проверяющий скрипт для сравнения 84, 112 и 168 предшествующих дней. Четыре непересекающихся контрольных периода, 3 филиала, 12 блюд, 4 032 одинаковые цели, 1 008 обучений градиентного бустинга. Наблюдаемые продажи и признаки сохранены в границах исходных синтетических дат. Параметры рабочего прогноза не менялись.
- TESTED. Два полных расчёта дали одинаковые файлы прогнозов и метрик. Проверяющий скрипт пересчитал 594 ячейки MAE, WAPE и смещения. Четыре независимых сопоставления с производственным worker дали 144 из 144 точек без расхождений. Три регрессионные проверки покрыли временную границу и подмену результатов.
- Результат. WAPE HGB для 84, 112 и 168 дней соответственно 26,82%, 26,42% и 26,14%. У среднего за последние 28 дней — 26,75%. При переходе с 84 на 168 дней зафиксировано улучшение в 10 из 12 сочетаний филиала и квартала.
- NOT TESTED. Переносимость вывода на продажи реальной столовой, фактический запуск нового меню или города.

## 2026-12-04 · Сравнение закупок у поставщиков и на рынке

- DONE. По одному ингредиенту за 7, 14 или 28 дней можно сравнить средневзвешенную цену, диапазон, цену известной части, количество с ценой и без неё, число документов и последнюю дату у каждого поставщика. Доступен фильтр основания поступления. Имя сохраняется в точности из учёта; неполный период и неизвестные данные видны отдельно. Датированные сторно применяются только к отчётам на эту или более позднюю дату.
- TESTED. 17/17 SQLite по сравнению и совместимости истории цен, отдельная проверка смены источника, PostgreSQL 16.15 5/5. Проверены границы периода, нулевые цены, неполная история, согласованный снимок при параллельном сторно и пагинация. В Chrome 6/6 mock-сценариев с KK/RU, телефоном, фильтрами, подменой источника и совпадением настоящего имени с подписью неизвестного поставщика.
- TESTED. Изолированный Chrome + API, REAL/TEST: приёмка 1 кг по 100 и 3 кг по 200 у одного поставщика дала среднее 175 ₸/кг; ещё 2 кг без цены остались вне среднего, литры второго ингредиента не попали в результат. Отдельно проверены рыночные 150 ₸/кг и 0 ₸ анонимного прихода. Более позднее сторно изменило следующий отчёт, сохранив предыдущий (1/1).
- NOT TESTED. Сравнение цен коммерческих контрагентов предприятия.

## 2026-12-04 · Проверка сырьевой себестоимости по цели кафе

- DONE. На экране себестоимости управляющий может задать процент сырья в цене порции. Для каждой позиции доступны фактическая доля по выбранному источнику цен, лимит в тенге, запас или превышение и рассчитанная минимальная цена для соблюдения цели. Используются точные величины до округления. Источник, день, филиал и область ответа проверяются; при неполной себестоимости результат остаётся неизвестным. Сценарий работает без записи цены меню.
- TESTED. 38/38 SQLite по себестоимости, закупочным ценам и каналам; 6/6 на временном PostgreSQL 16.15. Проверены цель с двумя знаками, скидка в один тиын и сторнирование приёмки. 11/11 Chrome с подменой API включают 390 px, оба языка, фильтры и отказ при несоответствии источника.
- TESTED. В реальном Chrome + FastAPI на синтетически заполненном REAL/TEST филиале для меню по 1500 ₸, цели 10% и рецепта 0.08 кг / 0.8 при цене прайса 1000 ₸/кг получен запас 50 ₸. В режиме зарегистрированных цен накладная по 2200.01 ₸/кг дала превышение и минимальную цену меню 2200.01 ₸. После её сторно — статус «Недостаточно данных». Проверка пройдена 1/1. Первый запуск стенда прервался на импорте во время параллельного редактирования другого модуля; повтор на согласованных файлах прошёл.
- NOT TESTED. Реальный фудкост, прибыль кафе и изменение продаж после пересмотра меню.

## 2026-12-04 · Реконструкция факторов старого прогноза

- DONE. При объяснении сохранённой факторной модели кассовые признаки восстанавливаются из её собственной истории, включая архивы без внешних календарных строк. При наличии исходных строк или их контрольной суммы сверяется значение внешнего фактора на дату прогноза; при несовпадении объяснение недоступно. Для старой карточки без исходных строк явно обозначено, что внешнее значение взято из сохранённой карточки.
- TESTED. Два сбоя полной регрессии предварительно воспроизведены на текущем коде. После исправления 27/27 целевых тестов API/worker прошли, включая настоящее обучение на двух блюдах, KZ-демо с погодными факторами, окно непрерывной истории, хэши и намеренные изменения сохранённых записей. Текущие цены/погода не используются для объяснения старого прогноза.
- NOT TESTED. Эксплуатация на данных предприятия.

## 2026-12-04 · Объяснение выбора истории в демо

- DONE. При попытке выбрать непрерывный отрезок истории на демонстрационных данных интерфейс теперь объясняет ограничение и доступный выбор на казахском и русском.
- TESTED. Общая проверка на 5c893aa запустила 1070 тестов; 1065 прошли, один POSIX-сценарий пропущен в Windows, четыре не прошли (две реконструкции факторного прогноза, ожидание миграции, пропущенный перевод). Пропущенный код HISTORY_WINDOW_REAL_REQUIRED добавлен. Проверки полноты веб-переводов прогнаны отдельно.

## 2026-12-04 · Остатки после принятых пересчётов

- DONE. При просмотре остатков и проверке обычного документа после принятого пересчёта сервис читает целиком только движения, необходимые для выбранного периода. Для старых движений сохраняются проверки филиала, хронологии, границ пересчёта, единиц, повторных номеров и сторно. Детали старых накладных и цены остаются доступны в журнале.
- TESTED. На изолированной SQLite с 2008 движениями и двумя фактически принятыми пересчётами (после 1000-го и 2000-го движений) текущий день загружал 8 полных записей вместо 2008. При попеременном сравнении старого и нового сервиса медианы семи локальных вызовов: preview 96.40 → 32.49 мс, текущий остаток 108.67 → 28.90 мс, проведение с откатом 225.83 → 83.42 мс. Часть служебных полей по-прежнему проверяется по всей истории.
- TESTED. На SQLite прошли 39 сценариев складского журнала/пересчётов и отдельная проверка старого документа с ценой. Три дифференциальные проверки прошли также на PostgreSQL 16.15. Для сравнения проверялись полные ответы, точность до 0.000000001, отпечатки preview, нулевые остатки, исторические даты между пересчётами и отклонение ошибочных данных.
- NOT TESTED. Время отклика под многопользовательской нагрузкой предприятия.

## 2026-12-04 · Проверка переноса старых цен накладных

- TESTED. Общий прогон обнаружил устаревшее ожидание теста переноса с версии 0014. После миграций строки со старой ценой 143.25 ₸ сохраняются, а новые поля номера накладной и журнала остаются NULL. Проверка уточнена без изменения данных или кода миграции. Пять соседних модулей unittest для миграций и номеров накладных прошли, 14/14.

## 2026-12-04 · Поставщик в расшифровке пересчёта

- DONE. В сверке расхождений остатков у складского прихода видны поставщик и бумажный номер. Записи двух поставщиков с совпадающими номерами можно отличить; неизвестный поставщик обозначен явно.
- TESTED. Исправление воспроизведено через Chrome + FastAPI на свежей тестовой базе: два поставщика под одним номером 00017/А привезли одну партию по 0.75 и 0.5 кг. До изменения поставщики не отображались. После изменения 1/1 проверка UI и 11/11 целевых тестов API прошли. Проверены три движения, два пересчёта и неизвестные количества отдельно в литрах.
- NOT TESTED. Сверка документов реального предприятия.

## 2026-12-04 · Почему закупка была отклонена

- DONE. В карточке решения доступны причина, автор и время утверждения или отклонения из аудита точной версии плана и данного филиала. Более раннее событие не выдаётся за сегодняшнее решение; при неизвестном авторе или отсутствии записи интерфейс показывает соответствующий статус. На отклонённом плане можно прочитать решение, без повторного утверждения или отправки заказа.
- TESTED. Chrome на RU и KK: 12/12 сценариев (в том числе аудит, пагинация, устаревшая версия и реальное ручное отклонение) и после уточнения даты ещё 2/2 на итоговых файлах, включая новое открытие отклонённого плана. TypeScript и Vite прошли.
- NOT TESTED. Новое действие на закупках действующего предприятия.

## 2026-12-04 · Вставка накладной из Excel в складской приход

- DONE. В черновике внешней накладной на обоих языках можно проверить и добавить сразу несколько партий. Количества и цены передаются десятичными строками. Ведущие нули, отдельные кг/л и различие между нулевой и неизвестной ценой сохраняются. Ручные строки остаются; грязная вставка блокирует preview и не попадает в журнал. Длинный черновик редактируется по страницам.
- TESTED. Пять браузерных сценариев с имитацией API проверили переход между страницами, телефон 390 px, казахский интерфейс, смену филиала, обновление preview и безопасный повтор с прежним ключом. Три теста парсера проверили границы количества, числа строк, единицы, даты, идентификаторы и целостность всей вставки.
- TESTED. Изолированный Chrome → FastAPI → SQLite (генерированный REAL/TEST) отклонил литровую позицию с ошибочным кг, сохранил ручную строку и добавил из вставки 1.125000001 кг по 1250.10 ₸ и 2.5 л без цены. В проверке до подтверждения было 0 документов, после проведения — ровно 1; повторное чтение остатков и закупочных цен подтвердило содержимое.
- NOT TESTED. Приёмка на документах действующего предприятия.

## 2026-12-04 · Проверка поправки к порциям на прошлых продажах

- DONE. Для новых прогнозов worker сохраняет отдельную выборку наблюдавшихся продаж и прогнозов выбранной модели из 28-дневной временной проверки. Управляющий может сравнить поправку от −50 до +50 порций на блюдо, выбрать вес недостачи или избытка и увидеть итоги отдельно для дней с распродажей, без неё и с неизвестным статусом. Запрос не изменяет прогноз или план приготовления. История старых прогнозов без сохранённой выборки остаётся доступной со статусом отсутствующих доказательств.
- TESTED. Сценарии API и миграции на SQLite и PostgreSQL, интерфейс на обоих языках, повторный просмотр при изменении исходных данных. В изолированном REAL/TEST сценарии Chrome + FastAPI + worker приготовили 112 дней истории, рассчитали прогноз и сопоставили четыре группы результатов с независимым расчётом по дням. Тест подтвердил отсутствие записанных поправок и планов после сравнения.
- TESTED. `python scripts/verify_portion_adjustment.py` воспроизвёл расчёт по четырём фиксированным окнам синтетической истории, 4032 наблюдениям и 665 дням блюда с признаком распродажи. При поправке +3 равновесный штраф вырос с 34033 до 34759, при весе недостачи 3:1 снизился с 71581 до 60937. Это штраф в порциях на наблюдаемых продажах.
- NOT TESTED. Реальная упущенная выручка, экономия предприятия и эффект внедрения у клиента требуют отдельного наблюдения.

## 2026-12-04 · Два управляющих открыли одну закупку

**DONE.** Если другой управляющий успел завершить решение по закупке, форма показывает итоговый статус. При попытке утвердить оставшуюся на экране старую версию API возвращает 409, и страница загружает принятое решение.

**TESTED.** В изолированном полном браузерном прогоне исходного коммита `c32a649` прошли 470 сценариев, 43 требовали отдельных фикстур и были пропущены. Один тест ждал поля причины после того, как предварительная проверка уже закрыла устаревшую форму. Две ветки теперь проверяются раздельно с двумя пользователями и реальным журналом решений. В Chrome на отдельной базе обе прошли по два раза, 4/4. В журнале сохранялась одна запись об утверждении. Проверены сборка Vite и одновременная работа локальных API, worker и браузера.

## 2026-12-04 · Выгрузка кассы из Excel и колонки на двух языках

**DONE.** Полный импорт продаж и перенос отдельных фактов в черновик смены читают оригинальные CSV, TSV или TXT в UTF-8, UTF-8 BOM и UTF-16LE/BE с BOM. Сервер вычисляет отдельные SHA-256 исходного файла и текста. Мастер распознаёт однозначные названия полей на казахском и русском и показывает выбранный разделитель. Повторяющиеся поля даты, филиала и источника требуют уточнения. В черновике явно указанная единица или валюта должна соответствовать порциям и тенге.

**TESTED.** Пять тестов байтового транспорта прошли на SQLite и PostgreSQL 16.15. В отдельном прогоне прошли 84 смежных теста API. При отправке 20 971 520 байтов FastAPI вернул 200. Nginx в WSL пропустил запросы по 23 MiB на четырёх кассовых маршрутах, а на обычном импорте вернул 413. В Chrome прошли 28 существующих сценариев переноса и импорта. Дополнительно прошли семь сценариев распознавания колонок, включая буквальный дубль названия и несовместимую валюту.

**TESTED.** В двух независимых локальных базах REAL/TEST проверены полные браузерные пути. UTF-16LE файл перенёс 20 порций по 1 250,10 ₸ в черновик. После ручного завершения обслуживания те же продажи появились в журнале и кухонном отчёте. Полный POS-импорт UTF-16BE отклонил строку с неизвестной доступностью. Исправленный файл после явного подтверждения создал ровно две записи, сохранил нулевую продажу и оставил пропущенный день неизвестным. Повтор операции с тем же ключом вернул исходную квитанцию. Условия запуска зафиксированы в `tests/e2e/pos_full_import_live.spec.ts`, `tests/e2e/day_close_transfer_live.spec.ts` и в разделе 4.4 README.

**NOT TESTED.** Выгрузка действующего предприятия, прямое подключение к кассе, облачный ingress и развёртывание Docker-образа. Проверочные файлы сгенерированы специально для испытаний.

### 2026-12-04 · Неполные старые заявки

**DONE / TESTED.** Если в старой заявке единица ингредиента записана ошибочным типом, реестр отмечает неполноту и продолжает показывать остальные заявки. Проверка на свежей SQLite прошла с пустым часовым поясом старого демофилиала и двумя заявками, одна из которых испорчена. Команда из корня проекта `python -m unittest test_stock_order_register.ReceiptRegisterTests.test_older_demo_without_timezone_and_malformed_unit_do_not_hide_other_orders -v` с `PYTHONPATH=tests;.` на Windows.

## 2026-12-04 · Накладные поставщиков и приёмка утверждённых заявок

**DONE.** Склад хранит номер внешней накладной отдельно от внутреннего номера движения. Два поставщика одного филиала могут использовать один номер. Повторный ввод накладной того же поставщика возвращает конфликт. Номер, включая начальные нули, виден в приёмке, истории цен, себестоимости, сверке заказа и связи со сторно. Для ручного ввода поставщика идентифицирует точное название. Миграция 0023 сохраняет прежние движения и восстанавливает номера только для ранее явно обозначенных внешних накладных с известным поставщиком.

**DONE.** На складе появился реестр утверждённых заявок по выбранному филиалу и периоду. Суммы измеряются отдельно в килограммах и литрах. В остаток по заявке входят подтверждённые связи с приёмками на выбранную дату с учётом сторно. Форма отличает отсутствие привязанных приёмок от непроверенных сведений. Переход из строки открывает нужную заявку и поставщика. Для проведения накладной требуется отдельное подтверждение человеком.

**TESTED.** В изолированной SQLite и PostgreSQL 16 прошли 8 сценариев номера и миграции, включая параллельную запись и повтор по ключу идемпотентности. В SQLite прошли 16 сценариев реестра и существующей сверки, в PG16 прошли 7 сценариев реестра. Проверка в Chrome через UI и FastAPI на сгенерированном REAL/TEST филиале провела две накладные № 00042 по 1 и 2 кг от разных поставщиков. После отказа в повторной приёмке остаток составил 13 кг при начальных 10 кг. На отдельной SYNTHETIC базе браузер, API и worker провели путь от прогноза и утверждения закупки до частичной приёмки, сверки и сторно с остатком по заявке 0,75 кг и 0 л. Отдельный запуск Playwright по market_receipt.spec.ts, stock_order_fulfillment.spec.ts и stock_order_register.spec.ts дал 14/14. Перед ним один из 30 тестов остановился по тайм-ауту открытия страницы во время параллельной регрессии; тот же сценарий прошёл при отдельном запуске. Для воспроизведения нужны отдельные учётные данные и новая база из scripts/prepare_stock_e2e.py. Вариант с --real-test используется в supplier_invoice_number_live.spec.ts, вариант с --supplier-order и worker — в supplier_order_live.spec.ts.

**NOT TESTED.** Живые поставщики, счета предприятия и отправка заказа в стороннюю систему. Данные испытаний созданы специально для тестов.

### Работа с пропуском в старой истории и сравнение с прошлой неделей

DONE. В режиме REAL управляющий может выбрать последние непрерывные наблюдения по каждому блюду. Все блюда должны иметь минимум 84 дня продаж подряд по дату расчёта. Сохранены исходные строки, перечень включённых дат на блюдо и число наблюдений, оставшихся за пределами расчёта. На экране сверки доступны средние ошибки прогноза и правила «продажи за неделю до этого дня» на одинаковых подтверждённых блюдо-днях. Для режима REAL сверяются сохранённые до начала целевого дня исходные данные, организация, источник, версия и закрытие смены. Исправление продажи неделю спустя не подменяет прежнее сравнение.

TESTED. Перед коммитом прошли 38 проверок прогноза, недельного сравнения и расчёта стоимости решений. Сборка TypeScript/Vite завершилась успешно. Отдельно прошли 8 тестов недельного сравнения на PostgreSQL 16.15, 12 сценариев Chrome и один сквозной синтетический сценарий. Ещё один сквозной тест с настоящим API и worker в режиме REAL/TEST подтвердил, что старый пропуск сначала вызывает отказ, а после выбора управляющего 84 наблюдения дают прогноз 24 порции и план закупки четырёх упаковок. План остался доступен для ручного утверждения.

TESTED. Для предшествующего коммита 95b735e полный серверный прогон на Windows обнаружил 989 тестов, из них 988 прошли и один POSIX-тест был пропущен. Тот же тест штатного завершения worker по SIGTERM отдельно прошёл в Linux. Обычная подготовка браузерных проверок теперь создаёт учебную организацию и отдельный пустой источник REAL/TEST. Проверены оба входа и наличие девяти файлов для тестового импорта.

NOT TESTED. Улучшение финансовых показателей действующего предприятия.

### Какие блюда затронул рост закупочной цены

DONE. На экране «Сегодня» раскрытие подорожавшего ингредиента показывает его вклад в рост стоимости одной порции по двум фактическим ценам одного поставщика. Учитывается норма нетто и выход сырья из применимой техкарты. До открытия техкарты не загружаются. Показаны охват меню, неизвестные рецептуры и до десяти самых затронутых блюд. Изменение или сторно приёмки между двумя чтениями требует обновить расчёт. Цены меню остаются решением управляющего.

TESTED. На изолированных SQLite прошли 52 проверки рецептур, FEFO и фактических цен, включая шесть новых. В PostgreSQL 16.15 прошли 6/6 в независимых схемах, включая конкурентную смену техкарты и приходной цены. Число SQL-запросов на техкарты одинаково для одного блюда и 51 блюда. В Chrome прошли 19 сценариев экрана «Сегодня» и первоначальной настройки, а также отдельный сценарий с настоящим API на REAL/TEST. Через обычный импорт и утверждение техкарты введена порция с 0,08 кг нетто и выходом 0,8. Сравнение цен 120 и 180 ₸/кг дало +6,00 ₸ на порцию и +240,00 ₸ на фактическую покупку 4 кг. Проверено одно из двух блюд. После отмены нового прихода вернулась предыдущая цена.

NOT TESTED. Пересмотр реальных отпускных цен и изменение прибыли предприятия.

### Пересчёт наличных в кассовых ящиках филиала

DONE. На экране кассы менеджер фиксирует начальный размен, наличные продажи, возвраты, внесения, выдачи, инкассацию и фактически пересчитанные деньги. Несколько ящиков одной точки учитываются вместе. При каждом исправлении сохраняются прежняя версия, причина и документы. Независимая сумма всех способов оплаты доступна на том же экране. Явные нули и неполный пересчёт различаются. Архив прежнего источника доступен для чтения по дате. Миграция 0022 создаёт пустую таблицу.

TESTED. На изолированных SQLite прошли 85 проверок кассы и миграций и 12 соседних проверок, в PostgreSQL 16.15 прошли 8 проверок, включая одновременную запись. В Chrome прошли 9 новых сценариев с подставленными ответами, 4 прежних теста кассы и 1 сквозной сценарий с настоящим API. Управляющий ввёл пересчёт 11 550 ₸, сохранил незаполненные поля, затем по документам получил 11 600 ₸ и расхождение −50 ₸. Аналитик прочитал обе версии. Сводка всех оплат сохранила свои 85 000 ₸. При просмотре прежнего источника POST отсутствует.

NOT TESTED. Пересчёт сотрудником действующего предприятия, физический кассовый ящик и обмен с фискальным оборудованием.

### Экран «Сегодня» на многолетней истории филиала

DONE. При построении задач сервер получает календарные дни продаж по блюду и месяцу. Полные строки нужны только на дату закрытия, остатки — на проверяемые даты, а квитанции просмотра — по идентификаторам текущих задач. Сохраняются прежние правила поиска пропусков, минимальной истории и позиций, которые давно перестали продаваться.

TESTED. На искусственной истории одного филиала за 1461 день с 16 блюдами полный SHA-256 ответа совпал до и после изменений. Объём чтения в Python снизился с 22 615 полных строк продаж до 759 календарных агрегатов и 15 строк нужного дня. Пик tracemalloc снизился с 30 706 426 до 2 358 805 байт. В одном локальном запуске время составило 0,533 с вместо 1,540 с. Прошли 21 проверка SQLite и 11 PostgreSQL 16.15. Отдельно проверены три отметки просмотра среди 1006 задач, високосный февраль, поздняя запись, чужие филиалы, переход от 83 к 84 наблюдаемым дням и разрывы истории.

NOT TESTED. Задержки под нагрузкой действующего предприятия.

### Первый филиал, отчёт дня и проверка аудита в Chrome

FIXED. Тест открытия филиала проверяет границы учебной истории на карточке учебного примера, а отсутствие учебных дат проверяет в шапке и в своих продажах. Моки задач дня получают идентификатор филиала. Права аналитика проверяются в сообщении для его роли. Поиск строки аудита начинается после открытия страницы аудита.

TESTED. На чистой базе прошёл реальный путь входа, регистрации первого филиала через CSV и обновления полномочий в сессии, 1/1 в Chrome. Отдельно прошёл переход к истории аудита. Два исправленных теста с подставленными ответами API прошли в группе 18/18. Первоначальный широкий запуск 437 сценариев дал 386 успешных, 35 пропущенных и 16 ошибок. Для всех 16 впоследствии получены успешные целевые прогоны на подготовленных окружениях. Единого повторного прогона всех 437 на этой версии пока нет.

### Время окончания блюд в рабочем отчёте

DONE. На экране «Сегодня» управляющий может выбрать время и увидеть, в скольких наблюдавшихся сменах каждое блюдо уже заканчивалось к этому часу. Продажи в закрытой смене, отсутствие блюда в меню и отсутствие данных различаются. При неизвестном времени окончания отчёт даёт нижнюю и верхнюю границы. Простой в минутах показывается только при записанном времени окончания и возобновления в тот же день.

TESTED. Три теста HTTP/SQLite прошли. В Chrome прошли семь разных сценариев, включая реальные запросы к изолированному API, закрытие четырёх дней, ограничения при неполном времени, подмену источника, невозможную дату и несовпадение часового пояса. Для интервала 12:40–13:05 показано 25 минут. Выбор 13:00 дал от одного до двух из трёх дней. Переключение часов не пишет данные и не требует нового запроса.

NOT TESTED. Реальное число ушедших гостей и их заказы неизвестны. Отчёт описывает наблюдения персонала.

### Пересечение с утверждёнными закупками перед решением управляющего

DONE. При открытии решения по закупке видны ингредиенты, которые уже включены в другие утверждённые закупки этого филиала на ту же дату, с количеством и ссылками на планы. Сравниваются проверенные натуральные объёмы, в том числе при разных поставщиках. Килограммы и литры разделены. Если часть документов проверить нельзя, интерфейс сообщает ограничение. Проверка сама не утверждает план, не заказывает и не принимает товар.

FIXED. В Chrome воспроизведён переход Back, при котором введённая для одного плана причина оставалась в открытом диалоге другого. Причина, отметка дефицита и команда теперь привязаны к точной версии, филиалу, контексту источника и аккаунту. После изменения версии или перехода решение открывается заново.

TESTED. 7/7 SQLite и 7/7 PostgreSQL 16.15. Конкурентное утверждение попало в повторное чтение, при этом первый ответ целиком сохранил первоначальный снимок. 8 проверок предупреждения в Chrome, включая отсутствие записи при просмотре и неполное покрытие. После исправления области действия команды прошёл запуск 11/11, включая Back/Forward, восстановление при конфликте версии и явный POST с причиной, отметкой и ключом идемпотентности.

NOT TESTED. Отправка заказов реальному поставщику и фактическое дублирование поставок. Совпадение количества в утверждённых планах само по себе этого не доказывает.

### Сопоставимые списания на 100 продаж

DONE. В разделе «Потери» управляющий выбирает два непересекающихся периода до 28 дней. Одно и то же блюдо сравнивается в парные дни недели, с одинаковым весом объёма продаж в обоих периодах. На экране есть исходные продажи и списания, стандартизованные результаты и причины исключений. В REAL подтверждается закрытие смены действующим источником. Незамеренное количество, распродажа, закрытое заведение и нулевые продажи не входят как нулевые списания. Чтение не меняет смены и склад.

TESTED. Полный раздел потерь 29/29 SQLite до добавления публичного идентификатора источника, 8/8 фокусных PostgreSQL 16.15. После добавления публичного идентификатора прошли 10/10 SQLite. Сверены разные привязки и версии источника REAL/TEST одного филиала, сокрытие чужой маркировки блюда и явный SYNTHETIC:null. 8/8 браузерных сценариев с замещёнными ответами. В Chrome с настоящим API и отдельной синтетической базой три смены закрыты штатно (1/1): 2 списания на 10 продаж против 1 на 20 дают 20→5 на 100. Отсутствующие и действительно нулевые измерения различаются. При изменении состава продаж исходные 46→14 на 100 превращаются в 30→30 при одинаковых весах.

NOT TESTED. Работа персонала реального филиала, причинный эффект и денежная экономия.

### Заметки управляющего об отклонениях по конкретному блюду

DONE. В сверке закрытой смены можно записать наблюдение или гипотезу, указать причину и пояснение. Каждая версия хранит проверенный прогноз, продажи, момент регистрации и ссылку на исходную версию закрытия. При изменении факта первоначальные цифры сохраняются. У следующего сопоставимого дня можно открыть записи за восемь предыдущих таких же дней недели; поздние версии отделены от тех, которые существовали до местной полуночи. Смена источника исключает запись против прежнего прогноза. Миграция 0021 добавляет пустой журнал в существующую базу.

TESTED. 76/76 SQLite (миграции и HTTP), 8/8 PostgreSQL 16.15. Три браузерных сценария на искусственных ответах и один Chrome с реальными API и worker. Управляющий записал наблюдение и гипотезу при 11 проданных порциях, потом исправил кассовый факт на 12. Аналитик видит исходные 11, изменившийся факт и историю версии. Потерянный ответ безопасно повторяется, при конфликте редактирования пояснение не пропадает.

NOT TESTED. Применение персоналом предприятия; запись наблюдения сама по себе не устанавливает причину отклонения. Сборка всего текущего дерева проверяется отдельным этапом.

### Проверка прав при выборе прогноза и восстановлении входа

DONE. Браузерные примеры отказа закупки и прав аналитика используют прогноз с конкретным филиалом и базовыми значениями неопределённости. Тесты истечения сессии теперь вызывают истечение именно на проверяемой операции. Фоновое чтение не подменяет проверку выхода из аккаунта. Поле точечного прогноза в примерах совпадает с API.

TESTED. 8/8 целевых сценариев Chrome: смена сессии при выходе и чтении, роли аналитика, указание отсутствующей даты/ингредиента и переход к нужному действию склада RU/KK. Отдельный чистый сквозной тест REAL/TEST: из пустой организации импортированы девять схем CSV, запущены настоящий worker, прогноз и закупка, подтверждение и экспорт (1/1). Синтетические операционные данные. В общем более раннем снимке 5f6ec53 исполнены 437 браузерных случаев, 386 прошли, 35 пропущены, 16 завершились с ошибками; целевые повторы здесь отдельно.

NOT TESTED. Данные или учётные записи действующего предприятия.

### Сверка цены накладной до проведения и после поставки

DONE. Принимающий видит, насколько сумма накладной на сопоставимый объём отличается от цены утверждённой заявки. Рост цены виден при проверке документа. В журнале расчёт использует принятые и действующие строки, учитывает несколько партий, сверхпоставку заказанного товара и сторно на выбранную дату. Отдельно видно количество без подтверждённой цены и товары вне заказа. Предпросмотр оставляет остатки и заявку прежними.

TESTED. SQLite 9/9, PostgreSQL 16.15 9/9 в независимых схемах. Для денежных итогов 500 сравнений с независимым целочисленным расчётом; проверены нулевая цена, дробные количества и несогласованные архивные тарифы. В Chrome с API и worker, на новом синтетическом складе, 1/1: цена заявки 1 000 ₸/кг, по первой накладной 1,25 кг за 1 000,40 ₸ дают разницу −249,60 ₸. Во второй накладной до проведения видна разница +125 ₸, исходный итог в журнале ещё не изменён. После проведения суммарная разница −124,60 ₸; после сторно первой накладной +125 ₸. Внеплановые 0,375 л масла не вошли. Никакая отгрузка или оплата не отправлялась. Клиент заново сверяет итог, цену, сумму и физическое количество перед показом.

NOT TESTED. Сверка накладной действующего поставщика и подтверждение фактического платежа.

### Достоверность листа отбора при потере сети

DONE. При отключении сети прежние указания по партиям скрываются. После подключения кухня получает новый рабочий план и актуальную позицию склада, затем снова предлагает отбор. Для показа проверяются суммы по партиям, выход, дефицит, филиал, дата, источник и согласованность версии рабочего плана.

TESTED. 4/4 браузерных теста с искусственными ответами: перебои сети, 9 некорректных ответов выбора рабочего плана, 21 нарушение количеств и доказательств, девять десятичных знаков, разные kg/L. В Chrome с настоящими API/worker на отдельном SQLite пройден сценарий склада KK и кухни RU (1/1). npm run build прошёл.

NOT TESTED. Отключение реального складского устройства во время физического отбора.

### Проверка перехода с экрана «Сегодня» к закупке

DONE. Браузерные подстановки прогноза отдают такой же идентификатор филиала и строки базового прогноза, как API. Сценарии перехода из «Сегодня» и восстановления задания закупки проверяются с работающим контролем филиала.

TESTED. 34/34 сценария Chrome на отдельном локальном Vite dev: выбор по ссылке, повторное открытие задачи закупки, перевод ошибок и конфликт версии при фоновом чтении во время редактирования смены. В исходном проходе по архиву 5f6ec53 три сценария получали неполные фиктивные ответы, ещё один требует dev-сервер для React-компонента и не выполняется в статическом preview.

NOT TESTED. Действующая касса в этих сценариях не участвовала. Ответы API для этих проверок заданы в браузерных примерах.

### Одинаковая проверка дизайна на Windows и Linux

DONE. Проверка происхождения CSS учитывает одинаковый текст со строками LF и CRLF как одинаковый стиль. Контроль импортируемых данных сохраняет побайтовую точность.

TESTED. На архиве 5f6ec53 воспроизведены обе разницы подписей среди 33 таблиц стилей, установлена точная причина в смешанных окончаниях строк. 2 теста подтвердили совпадение всего описания дизайна при смене окончаний и чувствительность к реальному изменению CSS и исходного CSV.

NOT TESTED. Визуальные различия браузерных движков этим сравнением не проверялись.

### Какие блюда можно приготовить при дефиците сырья в закупке

DONE. В закупке по выбранному кухней меню открывается сценарий на случай полного поступления запланированных упаковок. Замороженные рецепты, пересчёт, выход, фасовка и минимумы броней связываются с этим вариантом закупки. На общий ингредиент есть одно ограничение. Для целых порций приоритет получают подтверждённые заказы, затем максимально возможная доля оставшегося плана по каждому блюду и общее количество порций. При достижении предела поиска показано, что максимум общего числа не доказан. Просмотр не меняет заказ, кухню и склад. У старых версий без отдельного снимка броней видна необходимость их сверки.

TESTED. 8 проверок на SQLite, 7 на PostgreSQL 16.15. В 190 небольших сценариях решение совпало с независимым полным перебором. Chrome с настоящими API/worker и синтетическими данными: остаток 0,4 кг и поставка 0,5 кг дают 9 из 23 порций. Без поставки на 5 забронированных порций недостаёт 0,1 кг. Факты и исходные планы после просмотра сохранены. 12/12 браузерных проверок с замещёнными ответами, включая чужое блюдо/филиал/версию и подмену ингредиента, единицы, остатка и поставки. Финальная сборка web прошла.

NOT TESTED. Подтверждение фактических поставок и приготовления по этому сценарию реальным заведением.

### Подбор партий сырья для повара

DONE. В сохранённом плане кухни и на складе можно открыть лист отбора по срокам годности. Потребность суммируется по блюдам с учётом индивидуального выхода. Расчёт сверяет физический пересчёт и складской журнал и сообщает, что взять из каждой партии и чего не хватает. После зарегистрированного расхода блюд тот же план защищён от повторного отбора. Просмотр не проводит расход.

TESTED. 7/7 HTTP-проверок SQLite и 7/7 PostgreSQL 16.15 в изолированных схемах, включая согласованность чтения при одновременном изменении склада. В Chrome с реальными API и worker на искусственных данных из 120 порций двух блюд получилась потребность 12 кг. При остатке 10 кг дефицит составил 2 кг. После прихода ранней партии лист предложил 3 кг из неё и 9 кг из следующей. Отражённый расход остановил повторный отбор, а сторно восстановило расчёт. Пройдены оба входа RU/KK и npm run build.

NOT TESTED. Приёмка и подбор реальных партий персоналом действующей кухни.

### Закрытие смены — чтение проданных порций из Poster

DONE. Управляющий подключённого филиала REAL может явно прочитать отчёт Poster за конкретную точку и один день, проверить сопоставление товаров и перенести проданные порции в черновик. Используется GET dash.getProductsSales на фиксированном HTTPS-адресе провайдера. Регистрацию источника, точку, часовой пояс и сопоставление модификаций задаёт оператор. Сервер повторно проверяет доступ и отчёт после ответа поставщика; токен остаётся в процессе API.

TESTED. На SQLite и отдельном PostgreSQL 16.15 прошли одинаковые 15 тестов доступа, отчётов, сети и конкуренции. Нормы количества, неизвестные товары, неполная семья модификаций, смена учётного ключа и перераспределение продаж при прежней сумме требуют повторной сверки. Параллельная ручная правка сохраняется. Штатный SQLite-прогон исходных тестов Poster и переноса CSV — 31 проверка. Дополнительно проверено, что недопустимая модификация полностью исключает число своего блюда из просмотра. В изолированном Chrome использованы настоящие API и SQLite и искусственный ответ только внешней кассы: 10+2→12, затем 11+2→13; старое подтверждение отклонено. Повтор после потери уже успешного ответа вернул единственный черновик v1. Операционных продаж — 0, цена, доступное количество и признаки остались неизвестными. Прежние 18 сценариев CSV прошли, проверены KK и ширина 390 px.

NOT TESTED. Авторизация, полнота отчёта и граница операционного дня на настоящем аккаунте Poster в действующем заведении. Реквизиты предприятия не предоставлены.

### Обзор спроса по блюдам на две недели

DONE. Дополнительный режим прогноза показывает 14 оценок из одной точки времени, итоги первой и второй недели и сравнение с повторением предыдущей недели. Обучение прямой HGB использует только наблюдения, доступные к каждому учебному отсечению. Оценка точности проводится на четырёх последующих непересекающихся 14-дневных отрезках. Однодневный план и закупки используют прежний расчёт.

TESTED. Прошли 6 серверных проверок горизонта и 6 смежных проверок запаса, включая реальные задания worker при 139 и 140 днях истории. В Chrome прошли 14 проверок горизонта и запаса с живым on/off на 154 днях, шириной 390 px и обоими языками. Независимый пересчёт воспроизвёл 8 недельных и 4 дневных ошибки. Изменение будущих фактов не повлияло на прогноз, сформированный до их получения. На data/kz SYNTHETIC дневная MAE HGB / повтор прошлой недели: по трём филиалам 5,69/7,35; 4,40/5,72 и 5,95/7,72 порции. Для суммы второй недели простой способ оказался точнее в двух филиалах. На 50 блюдах и 181 дне дополнительные пять обучений заняли 4,62 с на этой машине. TypeScript и Vite прошли.

REGRESSION. На отдельном снимке 868ac69 полный Python-прогон завершён: 903 обнаружено, 902 успешно и 1 платформенный пропуск Windows, 913,591 с. Отдельный снимок не содержит последующих функций.

NOT TESTED. Прогноз продаж на горизонте двух недель в работающем заведении, график поставок на эти дни.

### Экономика блюда в зале и доставке

DONE. Для блюда с действующей рецептурой и датированными ценами прихода управляющий сравнивает два способа продажи. В каждом вводит свою цену, упаковку, фиксированные затраты и комиссию. Видны остаток до труда, налогов и постоянных расходов, целевая сумма и минимальная цена с округлением до тиына. Частичная стоимость сохраняется как неполная. Выбранные условия не меняют прайс или договор площадки.

TESTED. Пройдены 6 проверок HTTP и арифметики, 7 проверок совместной оценки сырья, TypeScript и живой Chrome на синтетической базе. При 0,08 кг нетто, выходе 0,8 и приходе по 1 500 ₸/кг получено 150 ₸ на порцию. На заданных пользователем условиях в зале остаётся 850 ₸, в доставке 680 ₸. Порог доставки 250 ₸; при требуемом остатке 100 ₸ — 375 ₸. Проверены значения на тиын ниже порога и точный знак при разнице менее тиына. Браузерный сценарий включал ширину 390 px и отсутствие записывающих запросов из сравнения.

NOT TESTED. Комиссии конкретных площадок и цены реального заведения.

### Поварская смена: хватит ли времени на выбранные порции

DONE. В сохранённом плане кухни можно открыть расчёт загрузки, задать размер партии и время работы по блюдам, общее время и состав смены. Неполная партия занимает время целой. Без нормы для ненулевых порций виден только известный объём работ; число людей остаётся неизвестным. Нормы своего филиала можно явно перенести из листа за эту или более раннюю дату. Время и число поваров менеджер задаёт для текущей смены. Отдельный лист сохраняется с причиной и доступен в каталоге.

TESTED. В Chrome с реальным API и worker 23 порции / 10 = 3 партии по 8,5 минуты, плюс 2 минуты на блюдо и 10 общих = 37,50 человеко-минут. При 1×30 нехватка 7,50 и нижняя оценка 2 повара. Неизвестное время проверено отдельно. После сохранения лист прочитали аналитик и складской сотрудник. Для другого варианта на 33 порции перенесена только норма блюда, расчёт показал 47,00 при запасе 73,00; изначальные кухня и закупка прежние. Прошли четыре браузерных проверки квитанций/ошибок и сборка web. SQLite: 6 HTTP, 93 миграционных и 33 смежные проверки. PostgreSQL 16: 8/8, включая параллельные идентичные и конфликтующие запросы и полный откат при ошибке записи.

NOT TESTED. Фактические замеры времени поваров в заведении, график отдельных рабочих мест и оборудования.

### Касса: какие дни действительно можно сопоставить

DONE. Для периода до 31 дня управляющий может включить сравнение с предыдущими такими же днями недели. Учитываются только пары подтверждённых полных отчётов филиала одного типа и источника. Виден состав и причины исключения каждой пары, оборот после возвратов, количество чеков, сумма возвратов и средний чек по сопоставимой части.

TESTED. Четыре новых и семь прежних проверок HTTP/SQLite, шесть браузерных сценариев с моделированными ответами, сборка web и живой тест аналитика на отдельной базе REAL/TEST прошли. При полном обороте выбранных четырёх дней 1 200 ₸ сопоставимы только две пары. По ним чистый оборот составил 90→200 ₸, чеки 4→4, средний оплаченный чек до возвратов 25→60 ₸. Тип отчёта расходился у одной пары, у другой отсутствовала сводка. Границы месяца, года, високосный день и нулевой знаменатель проверены.

NOT TESTED. Влияние цен, времени работы и состава посетителей действующего бизнеса.

### Верхний ориентир заготовок по выбранному блюду

DONE. Менеджер может дополнительно оценить запас к прогнозу HGB по истории. Перед решением видны отдельный проверочный период, число превышений до и после поправки и её цена в порциях. Для оценки используются два независимо замороженных по времени расчёта и 28 предыдущих дней для поправки каждого блюда. При истории короче 112 дней причина недоступности сохраняется. Основной прогноз, кухня и закупка остаются независимыми.

TESTED. Три синтетических филиала data/kz, 04–31.12.2025: превышения 121→61 из 1008 блюдо-дней, ориентир в среднем выше на 3,30 порции. Для самсы первого филиала: 9→3 из 28, плюс 8,34 порции; для отдельных блюд увеличение ориентира не сократило число превышений. Пройдены 6 новых и 28 смежных серверных тестов, 6 браузерных случаев нового режима и реальный запуск через форму с worker и сохранением. Обычные predictions совпали с выключенным и включённым флагом. Проверена вёрстка 390 px и сборка Vite.

REGRESSION. В отдельном дереве c5d8e62 выполнено 884 теста: 882 успешны, 1 пропуск Windows и 1 отказ — три сообщения заявки поставщику не имели общего перевода KK/RU. В этой версии добавлены все три и перевод отказа верхнего ориентира; test_ui_copy повторно прошёл. Полный результат нового снимка учитывается отдельно.

NOT TESTED. Снижение списаний или улучшение наличия в действующем заведении.

### Закупка с дефицитом: минимальный достаточный бюджет

DONE. В результате расчёта показаны минимальная стоимость допустимых целых упаковок, сумма бюджета с округлением вверх до тиына и физические причины, которые деньгами не устранить. При достижении предела поиска цена остаётся неизвестной. Новый расчёт открывается с прежним прогнозом, режимом и вариантом кухни. Запуск и утверждение остаются отдельными решениями человека.

TESTED. Пять серверных проверок включают 320 малых задач с независимым полным перебором, разные MOQ, цены с долями тиына и недопустимые комплектации. В браузере реальный worker пересчитал два исходных плана с 0 ₸. Для p90 потребовались четыре упаковки на 2 000 ₸, для выбранных пользователем порций (31) — шесть на 3 000 ₸. Оба новых расчёта закрыли дефицит. Переход в форму сам не создавал работу; исходные документы и их версии сохранились. Семь браузерных проверок крайних состояний, TypeScript и сборка Vite прошли.

NOT TESTED. Расчёт по предложениям действующих поставщиков предприятия.

### Сверка выплат площадки доставки с банком

DONE. Управляющий заносит период, площадку и отчёт, сверяет пять исходных сумм и добавляет подтверждённые банковские операции, целиком относящиеся к отчёту. Исправления и аннулирование сохраняют историю. При неполном банковском подтверждении результат сверки неизвестен. Кассовая сводка учитывается отдельно.

TESTED. В отдельной базе REAL/TEST через браузер проверены отрицательная выплата −12 000,00 ₸, две операции на −11 899,75 ₸ и расхождение +100,25 ₸; проверены последующее аннулирование, история и роль аналитика. Пять браузерных проверок с подменой ответов и сборка web прошли. На SQLite прошли 6 тестов API, 91 миграционная и 25 смежных проверок. На отдельном PostgreSQL 16 прошли 2 миграционные и 6 API-проверок, включая откат и конфликт при повторном использовании банковской операции.

NOT TESTED. Независимая сверка по реальной банковской выписке и подключение к внешней площадке.

### Procurement scenarios from verified dish quantiles

DONE: The procurement form loads the chosen forecast and checks every dish before enabling median or upper stress scenarios for both historical and factor HGB. Manual kitchen plans keep their chosen portions.

TESTED: Six targeted browser scenarios passed, including a live factor HGB forecast through inventory into a saved p90_stress plan with the expected ingredient mass. TypeScript and Vite production build passed. The existing 24 adjacent browser scenarios passed in the broader run.

NOT TESTED: Hardware POS or supplier transmission for this change.

## 03.12.2026 — источники признаков и риск по выбранному блюду

DONE. Обучение и применение факторного прогноза используют цены, акции и отметки об окончании блюда только за предшествующие дни. Состав факторов для исторической проверки определяется до первого проверяемого дня. Для внешних архивов без времени публикации эта оговорка видна в интерфейсе. Новые расчёты показывают по каждому блюду среднюю ошибку в порциях и количество выходов продаж за границы p10–p90. Точечные методы сохраняют только точечные характеристики. Ранее сохранённые прогнозы показывают собственные допущения.

TESTED. 28 проверок факторной модели, дат, объяснений и API; 19 проверок сводки по блюдам и выбора модели. В Chrome отдельно проверены 3 сценария факторов и 8 сценариев отображения; реальный worker сохранил прогноз HGB и базовый прогноз, показатели блюд сверены после перезагрузки. На 1 008 наблюдениях трёх филиалов data/kz (SYNTHETIC, 04–31.12.2025) у старого факторного HGB MAE 4,902 порции и покрытие 78,67%, после исправления MAE 4,991 и покрытие 78,27%. Изменение цены и акции тестового дня не меняет признаков этого же дня. У обычного HGB по самсе первого филиала продажи превысили p90 в 9 из 28 дней, наблюдаемое покрытие 64,3% при 78,3% в целом по филиалу.

NOT TESTED. Качество на данных реального заведения и первичная дата публикации каждого исторического внешнего фактора.

Сверка локальной базы после запуска миграций. Поиск подтвердил резервную копию именно data/asboljam.sqlite от 10.10.2026 и её контрольную сумму. Независимое восстановление копии и двукратная миграция в отдельном временном файле дали полное совпадение количеств и хешей содержимого всех 35 таблиц с текущей базой, целостность SQLite в порядке, нарушений внешних ключей нет. Снимок непосредственно перед декабрьской миграцией не обнаружен.

## 03.12.2026 — безопасная генерация схемы API

DONE. Импорт ASGI-приложения и построение OpenAPI больше не открывают соединение с базой и не запускают миграции. Обычный старт сервера выполняет их до первого запроса. Явный вызов фабрики приложения сохраняет прежний контракт для команд и тестов, которым сразу нужна подготовленная база.

TESTED. Отдельный процесс с подменой подключения, настроенный на файл временной SQLite, построил настоящую схему API без единого соединения и без создания файла. После запуска этого же приложения служебная готовность вернула 200, защищённая сессия — 401, штатные версии схемы установлены и таблица пользователей пуста. Прошли 32 проверки загрузки, конфигурации и анализа смен.

Состояние локальной копии. При генерации OpenAPI до этого исправления импорт запустил миграции на data/asboljam.sqlite с 0014 до 0018. Проверено в режиме только чтения: таблицы stock_receipt_prices, meal_reservations, cash_day_revisions и stock_receipt_orders пусты. Старые версии схемы вручную не восстанавливались.

## 03.12.2026 — фактическая приёмка утверждённой заявки

DONE. Управляющий переходит из группы поставщика в утверждённом плане к приёмке, кладовщик также может выбрать заявку на складе. Склад записывает фактические партии и цену с накладной, подтверждает предварительный просмотр. Сверка показывает заказанное, принятое, недостачу, излишки и известную стоимость на выбранный день. Внеплановый товар, неполная цена и сторно остаются видны. Ранее зарегистрированные приходы не приписываются поставщику задним числом.

TESTED. В Chrome реальный worker рассчитал план на 2 кг, менеджер утвердил заявку, кладовщик отдельно принял 1,25 кг по 800,32 ₸. Недопоставка составила 0,75 кг. Второй приход дал излишек 0,5 кг и внеплановые 0,375 л без цены. После сторно первой накладной аналитик увидел недостачу 0,75 кг и подтверждённую часть стоимости 1 125 ₸; неизвестная стоимость жидкости осталась видна. Проверены обе кнопки перехода из утверждённой закупки, запрет записи для аналитика и независимые физические остатки. В SQLite прошли 7 проверок API, 89 миграционных проверок и 47 проверок существующего склада. В PostgreSQL 16.15 прошли 2 проверки 0018 и 5 проверок API с откатом при ошибке записи. В браузере прошли 32 сценария новой сверки и ранее доступного склада; затем повторно проверены 4 сценария после изменения выбора даты. Итоговый сквозной прогон на отдельной базе занял 23,7 секунды.

NOT TESTED. Электронный документооборот с поставщиком и данные действующего предприятия.

## 02.12.2026 — заявка для конкретного поставщика

DONE. У каждой группы поставщика в утверждённой закупке появилась кнопка для скачивания отдельной заявки на языке интерфейса. В файле указаны режим данных, филиал, плановая дата, версия решения, коды, наименования, упаковки, единицы, цены и итог этого поставщика. Источник — сохранённая версия закупки. Скачивание не отправляет документ и не создаёт складской приход.

TESTED. Проверка API на отдельной SQLite подтвердила отсечение чужих поставщиков и внутреннего бюджета, явное утверждение, версию, роли, разделение организаций, вывод кг и л без суммирования между единицами, нулевую цену и сумму 1 208.7225 ₸ без потери дробной части. Проверены CSV на двух языках и экранирование названий из справочника. В Chrome на отдельном демонстрационном филиале пройден полный путь от импорта продаж до ручного утверждения. Из одной закупки скачаны две разные выгрузки: заявка одного поставщика (1 106 байт) и внутренний план (5 509 байт). Сборка TypeScript/Vite прошла.

NOT TESTED. Отправка поставщику, подтверждение им цены или сроков.

## 02.12.2026 — кассовые итоги филиала

DONE. Из закрытия смены управляющий открывает сводку всех касс за выбранный день. Указывает источник, сумму оплаченных продаж после скидок, число чеков и возвраты. Версия, исправления с причиной и аннулирования сохраняются отдельно от кухонных порций. За период до 31 дня видны пропуски, оборот за покрытые даты и средний чек, взвешенный по числу чеков.

TESTED. SQLite: 7 тестов API, 87 миграционных проверок и 18 проверок рецептур и совместимости. Во временном PostgreSQL 16.15 прошли 9 из 9 проверок API и миграции 0017, включая отказ во время записи и откат. В Chrome на отдельной организации REAL/TEST управляющий зарегистрировал сводку, исправил, аннулировал и вновь ввёл её. Аналитик увидел 2 из 3 дат и 2 750 ₸ за чек (11 000 ₸ / 4). Проверены 4 браузерных случая с подменой ответов и сборка TypeScript/Vite. При возврате без продаж оборот может быть отрицательным, средний чек неизвестен.

NOT TESTED. Получение итогов непосредственно от кассового аппарата действующего заведения. Сводки в проверках были введены вручную.

## 02.12.2026 — план кухни с учётом закупочной цены

DONE. В форме приготовления управляющий сравнивает распределение порций при равном приоритете и с учётом сырья по датированным приходам, цены меню и подтверждённых броней. Сравнение учитывает доступную мощность кухни. Изменить черновик и сохранить решение нужно вручную. Сохранённая версия показывает рекомендацию и фактически выбранные порции. При неполных ценах денежный вариант недоступен. Суммы характеризуют модельный критерий при крайних значениях прогноза, без оценки фактической прибыли.

TESTED. Для двух искусственных блюд проверены варианты [3,3], [5,1] и ручной [4,2]. Перебор 720 малых задач подтвердил оптимальное значение целевой функции. Проверены 9 новых и 26 существующих серверных тестов, 2 браузерных случая неполноты и изменения источника, 2 проверки переводов и сборка. В отдельном Chrome и SQLite с реальным API и worker управляющий получил отказ на устаревший расчёт после прихода с новой ценой, повторил сравнение и сохранил 11 порций при рекомендации 12. После перезагрузки видны оба значения. На статической сборке 6 сквозных сценариев workflow прошли без повторов, включая вход, неверный и верный импорт, продажи, расчёт, явное утверждение и CSV.

NOT TESTED. Работа на смене действующего предприятия и влияние рекомендации на фактические затраты.

Отдельная проверка 12 серверных сценариев и 24 браузерных сценариев формы выявила и подтвердила исправление для действующей кухни. Новый денежный план можно составить только на текущую незакрытую смену или следующий день. Просмотр и повтор ранее сохранённого решения доступны. При изменении исходных данных форма сохраняет введённые числа и открывает новый прогноз в соседней вкладке.

## 02.12.2026 — первый рабочий день в новом кабинете

Кабинет, в котором администратор уже начал загружать свои справочники, предлагает продолжить настройку. Доступность загрузки демоданных определяется по всей организации теми же правилами, что и обработка запроса. Если филиал уже есть, а меню ещё пусто, общий вход в импорт предлагает сначала блюда. Явно открытый тип импорта сохраняется.

На чистой регистрации столовой в Алматы без CSV загружены 12 казахстанских блюд, 8 772 строк продаж, 49 строк рецептур и 18 складских позиций; пользователь дошёл до формы расчёта, без автоматической закупки. В отдельной искусственной REAL/TEST организации администратор загрузил филиал и одно блюдо и увидел его в форме закрытия смены. Проверены частичная настройка, параллельный импорт, три браузерных проверки оболочки, 14 тестов жизненного цикла организаций, 10 тестов демоданных и сборка. Ранее зафиксированный продуктовый снимок 70cc747 прошёл полный изолированный unittest: 829 обнаружено, 828 прошли, 1 пропущен.

## 02.12.2026 — автоматический выбор метода прогноза

Метод можно выбрать в форме прогноза. Режим auto_history сравнивает сезонный прогноз, среднее за 28 дней и HGB на отдельном временном отрезке. Затем фиксирует выбор и оценивает его на последующих 28 днях; на сайте показаны оба периода и ошибка в порциях. При истории от 84 до 111 дней хотя бы у одного блюда используется HGB с пояснением. Сохранённый результат всегда содержит фактически использованную модель; у базовых моделей интервалы остаются пустыми.

Прошли 7 новых тестов (включая реальный worker), 16 проверок движка, 19 режима REAL, 10 факторов. Два полностью живых сценария Chrome на независимых локальных SQLite прошли: на 112 днях регулярной недели выбрана сезонная модель, закупка рассчитана по точечному прогнозу и осталась неутверждённой; на 84 днях показан HGB и причина fallback. На трёх филиалах поставляемого синтетического data/kz были выбраны HGB. Средние абсолютные ошибки последующей проверки — 5,45; 4,20; 6,14 порции соответственно, по 336 наблюдений для каждого филиала. Преимущество над явным выбором HGB в этом примере отсутствует. На отдельной проверочной фикстуре победитель отбора по скользящему среднему уступил на следующем отрезке, и система сохранила этот результат.

## 02.12.2026 — рост закупочных цен на экране «Сегодня»

При наличии новой приёмки в текущий рабочий день управляющий видит поставщика, ингредиент, изменение цены и разницу стоимости принятого объёма. Строки сравниваются внутри филиала и единицы измерения, по последним сопоставимым закупкам у того же поставщика. С экрана можно открыть историю цен на нужную дату. Приёмки, отменённые в журнале, исключаются.

Прошли 5 тестов API, 4 браузерные проверки с подменой ответов, сборка web и Chrome c настоящим API на искусственной REAL/TEST-базе. Для 4 кг повышение со 120 до 180 ₸/кг дало +240 ₸; последующее снижение цены убрало предупреждение, а его сторно вернуло первоначальное повышение. План запроса SQLite подтвердил индекс по организации, филиалу и дате. Замеры производительности PostgreSQL на реальном объёме закупок остаются открытыми.

## 02.12.2026 — проверка порций по предыдущим сменам

Управляющий меняет число порций в черновике и видит, как этот объём соотносится с восьмью такими же днями недели у блюда. Продажи сверх указанного количества, дни с отметкой «закончилось» и дни, когда блюда не предлагали, показаны отдельно. Каждое использованное наблюдение проверяется по отпечатку всей сохранённой строки продаж данного расчёта. Для архивного результата без полных доказательств или устаревшего плана сравнение недоступно.

Прошли 22 теста объяснения прогноза, аналогов и сверки склада. В Chrome и локальном API с настоящим worker HGB семь из восьми четвергов содержали наблюдаемые продажи. Для десяти порций в пяти случаях продали больше, в одном блюдо закончилось, в одном наблюдаемые продажи укладывались в план. Изменение на 0 и 30 порций пересчитывало сравнение без запросов. Сохранённые 30 и 5 порций проверены пользователем с правами аналитика. Живой сценарий и две браузерные проверки архивных и устаревших данных прошли. Бизнес-эффект на предприятии пока не измерен.

Отдельный smoke на PostgreSQL 16.15 в локальном WSL прошёл 29 проверок: 6 миграций, 11 проверок истории цен, 7 проверок банкетных заявок, 4 проверки рыночных поступлений, 1 PostgreSQL-проверка отката и повтора с временным триггером. Один тест со специфическим для SQLite триггером пропущен и покрыт этим отдельным серверным тестом. Кластер с искусственными данными остановлен после проверки.

## 02.12.2026 — сверка расхождений между физическими пересчётами

В складском журнале доступно сравнение двух подтверждённых пересчётов. По каждой партии показаны посчитанные остатки, приход, расход, корректировки, сторно и документы. Ожидаемое количество сравнивается с фактом в единице этой партии. Для нового лота, впервые обнаруженного при пересчёте, исходное количество неизвестно.

Прошли 5 интеграционных тестов нового отчёта, 6 прежних тестов пересчётов и TypeScript. В Chrome с локальным API и отдельной SQLite (искусственный REAL/TEST) журнал дал 11,125 кг, пересчёт — 9,625 кг. Разница −1,5 кг отделена от неизвестной разницы по другой партии в литрах. Просмотр не создал новых документов. На копии рабочей базы подтверждены backup → restore → миграции 0015/0016 → повтор миграций, целостность и внешние ключи. Число записей в 31 прежней таблице данных не изменилось. Исходная база осталась на 0014.

## 02.12.2026 — приёмка покупки на рынке

Оператор различает внешний документ поставщика и внутреннюю запись торговой точки. Для рыночной закупки обязательны номер записи, пояснение, торговая точка, количество и фактическая цена каждой позиции. После предпросмотра требуется отдельное подтверждение. Сторно и история цен сохраняют основание исходной записи. У записей до миграции 0016 оно остаётся неизвестным.

Прошли 4 новых комплексных HTTP-теста, 12 регрессионных HTTP-тестов цен, 85 проверок системы миграций, сборка React, браузерный путь внутренней записи и контрольный путь двух внешних документов. На свежей синтетической SQLite цена изменилась с 400 до 475,20 ₸/кг; после сторно отменённая цена перестала участвовать в расчёте. Реальные платежи и отправка поставщику не выполнялись.

## 02.12.2026 — запуск блюд и оценка измеренных списаний

В сценарии запуска блюда доступна история аналогов того же филиала, за одинаковые дни недели до выбранной даты. Учитываются состав и порционность рецепта, факт предложения блюда и дни, когда запас закончился. Единственный аналог даёт только наблюдаемую историю. Два или три подходящих блюда дают ориентир. В управлении списаниями можно раскрыть стоимость сырья по рецепту и ценам приходов на день измерения. Неполная рецептура либо отсутствующая цена оставляет полную сумму неизвестной. Подсчёт ничего не списывает со склада.

Проверки запуска: 8 тестов API, 4 браузерных проверки экрана и живой Chromium с API на новой синтетической базе. При средних продажах аналогов 20 и 36 результат 28 порций. На ретропроверке декабря 2025 (data/kz, филиал 1, продажи тестируемого блюда скрыты) прежнее правило одного аналога давало среднюю абсолютную ошибку 34,79 порции на 62 сочетаниях дня и блюда против 23,03 у среднего по остальным блюдам того же дня недели. Порог был изменён: единственный аналог больше не даёт числовой рекомендации. Превосходство над базовой моделью и продажи предприятия не подтверждены.

Проверки списаний: 7 тестов API, 14 прежних тестов фактов закрытия, 20 браузерных сценариев учёта и печати. Живой Chromium, FastAPI и отдельная SQLite: подтверждённая рецептура 0,08 кг на порцию, выход 0,8, приход 1500 ₸/кг; две списанные порции дали 300,00 ₸. После исправления сохранённых API-контрактов и переводов прошёл фокусный повтор 17/17, включая оба сбоя прежнего полного прогона (828 тестов, два сбоя, один пропуск). Проверок на предприятии и PostgreSQL на этом этапе не проводилось.

## 02.12.2026 — подтверждённые банкеты и заказы

Заявка на дату и филиал содержит номер и порции блюд. Менеджер может внести и отменить её с причиной; сведения о гостях не требуются. В предложении кухни сумма по блюду задаёт минимальное обязательство. При превышении вместимости возвращается требуемый минимум; изменённые заявки требуют повторного расчёта. Для ранее сохранённого плана отдельная сверка показывает текущую нехватку и сохраняет исходный вариант. Миграция 0015 не создаёт заявок из старых продаж.

**Проверено.** Семь HTTP-сценариев заявок и 83 теста миграций прошли на изолированных базах. Для оптимизатора, API предложения и прежних производственных планов прошли 26 тестов. В живом браузере и на свежей базе: шесть обещанных порций, новый заказ ещё на две во время редактирования, устаревшее сохранение получило 409; после пересчёта сохранены 11 при минимуме 8 и лимите 12, повторное открытие подтвердило значения. Сквозной тест с обучением HGB прошёл за 49 с. В отдельном браузерном наборе проверены создание, отмена, роли, дата и восстановление повторного запроса. Полный Python-прогон этого этапа запущен отдельно, результат пока не указан.

## 02.12.2026 — лимит кухни и изменение стоимости блюд по накладной

**DONE.** В плане приготовления управляющий выбирает лимит в порциях и приоритет ошибок. Для каждого блюда с диапазоном p10–p90 рассчитывается целое количество. Метод минимизирует сумму наибольших отклонений внутри диапазона при относительных весах 1/1, 1/3 или 3/1. Каждая порция занимает одно место. Предпросмотр применяется в черновик вручную; сохраняются параметры, исходная рекомендация и поправки. В истории закупочных цен открывается влияние отдельной накладной на порцию блюда, включая случаи неполной оценки.

**TESTED.** 3 теста оптимизатора (включая независимый целочисленный перебор), 6 тестов HTTP планирования, 5 HTTP-тестов влияния накладной. В браузере 29 уникальных сценариев планирования с подстановкой API проверены, один потребовал замены неоднозначного селектора и прошёл отдельно. Включая настоящий API и отдельную SQLite, receipt_cost_live.spec.ts прошёл весь путь: две закупочные цены, +25%, влияние накладной +30 ₸ на порцию и оценка 150 ₸. npm run build и генерация контрактов прошли.

**TESTED LIVE.** Проверен живой HGB → штатный worker → предложение 12 порций → ручная правка до 11 → сохранение и перезагрузка: вариант сохранил 11 порций и исходную рекомендацию 12 (отдельная SYNTHETIC SQLite, kitchen_capacity_live.spec.ts, PASS 21,1 с). Добавляются подтверждённые заказы для конкретного филиала и даты. Реальный пилот, замеры трудоёмкости разных блюд, PostgreSQL и мобильный клиент на этом этапе не проверялись.

## 02.12.2026 — изоляция тестового API

Импорт фабрики FastAPI в тестах теперь открывает отдельную базу в памяти. После импорта исходная конфигурация процесса восстанавливается. Явно выбранная база следующего вызова create_app по-прежнему используется. Пройдены 6 проверок загрузки и конфигурации. Дополнительно unittest обнаружил 812 тестов с временным путём вместо рабочей базы: файл по этому пути не появился. Это проверка обнаружения тестов, а не полный прогон.

## 02.12.2026 — закупочные цены и сырьё на порцию

**DONE.** В журнале склада сотрудник записывает цену закупки за кг или литр и поставщика, проверяет документ и проводит его. На вкладке цен можно сравнить сопоставимые приёмки. В разделе стоимости ингредиентов появился выбор цен из приёмок по состоянию на дату. Даты сторно, филиал и единицы учитываются. При отсутствии однозначной цены полный итог остаётся неизвестным.

**TESTED.** Изолированный браузер с реальной API и отдельной синтетической SQLite прошёл цепочку «вход → открыть журнал → две накладные → рост 25% → 150 ₸ сырья на порцию → неизвестная стоимость до первого прихода». Запуск Playwright: receipt_cost_live.spec.ts. Отдельно прошли 25 браузерных сценариев склада с подставленным API, 9 сценариев экрана стоимости, 12 HTTP-проверок цен и 81 проверка миграций. Проверки пересекаются с прежними наборами, результаты не суммируются.

**Условия.** Старый складской тест при импорте приложения автоматически применил 0014 к локальной рабочей SQLite. Проверка только на чтение подтвердила версию 0014 и 0 строк новой таблицы. Примерные документы созданы в отдельной базе. Фактический сквозной тест предприятия и PostgreSQL для этой миграции не проводились. Следующий этап в работе — подбор порций под мощность кухни.

## 01.12.2026 — стоимость ошибок планирования и усиление диплома

**Контекст:** прочитаны все 8 страниц `проблеиыобще.pdf`; «20/100» — самооценка пользователя. Сопоставлены существующие функции и сохранённое исследование от 21.11.2026; работа продолжена локально без пересоздания проекта.

**DONE:** чистый модуль `apps/api/decision_evaluation.py`, runner `scripts/run_decision_research.py`, независимый `scripts/verify_decision_research.py`, 25 тестов; научная постановка, карта этапов и протокол в `docs/research`. Шесть фиксированных вариантов + выбор по прошлым окнам; пять условных соотношений Co/Cu; post-hoc stockout-подгруппы, индивидуальные границы при неизвестном спросе, явные неизвестные значения, Decimal/half-up, общие даты и проверка полноты.

**TESTED — выполненные команды и результаты:**

- `python -X utf8 -m unittest tests.test_decision_evaluation -v` → **25/25 PASS**, 0.166 с (время внутри unittest).
- `python -X utf8 -m unittest tests.test_engine tests.test_research tests.test_day_factors -v` → **29/29 PASS**, 47.710 с. Это связанные проверки, не полная регрессия.
- `python -X utf8 scripts/run_decision_research.py --output .cache/diploma-upgrade-20261201/decision-research-final --reuse docs/diploma/predas-detailed-20261121/research/research-output --manifest docs/diploma/predas-detailed-20261121/research_manifest.json` → **exit 0**: 5 040 целей, 1 008 первоначальных, 4 032 тестовых, 665 со stockout; 141 120 расчётов / 60 выборов. Старые модели повторно не обучались. Первоначальный отказ из-за неоднозначного basename манифеста исправлен на folder-scoped matching; итоговый запуск выполнен в новой папке.
- `python -X utf8 scripts/run_decision_research.py --output .cache/diploma-upgrade-20261201/fresh-branch-1-final --branch 1 --folds 2` → **exit 0**: новый fit, 672 цели / 336 тестовых / 47 со stockout; 11 760 решений. Данные и даты не сдвигались.
- Независимый `verify_decision_research.py` на replay и fresh → **PASS**, точные команды в `artifacts/research/decision-cost-20261201/checks.json`. Проверены 141 120 + 11 760 решений, 60 + 5 выборов прошлого; 2 016 новых прогнозных строк / 6 048 чисел совпадают с прежними, max difference 0. Bootstrap-percentile границы независимо не пересчитывались; отдельный тест проверяет точно известный постоянный парный эффект.
- `python scripts/check_secrets.py --no-report` → **PASS**, 5 535 кандидатов на момент запуска, 0 находок; прежний dirty security-scan не перезаписывался. Финальный staged scan выполняется отдельно перед commit.

**Наблюдения:** при равной цене ошибок selector уменьшил сценарную стоимость относительно rolling на 4,98%; при Co:Cu=3:1 общий показатель +7,81%, но без отмеченного stockout −1,78% и исследовательский интервал пересекает ноль. HGB WAPE исходных прогнозов 25,05%; покрытие p10–p90 76,81% при номинальных 80%. Это SYNTHETIC и заданные коэффициенты затрат, не фактическая экономия, списания или восстановленный спрос.

**IN PROGRESS:** усиление диплома в целом. **TODO:** историческая стоимость приёмок/потерь, интеграция выполнимого плана по риску, один POS, пилот и экспериментальная глава. Первые два этапа не требуют реального бизнеса для разработки на тестовых данных. **BLOCKED внешними данными:** реальный эффект и live POS без предприятия/аккаунта; требования кафедры не предоставлены. Оценка готовности в процентах не присваивается.

**NOT TESTED:** полная Python-регрессия, web build/E2E, Android, PostgreSQL runtime, production, реальный бизнес. API/UI/рабочая БД/серверы не менялись. Большие ранее успешные исследования не повторены; полный fresh на 3 филиалах в новом runner не запускался. Контракты и OpenAPI не менялись, поскольку их исходная схема/копирайтинг/importer не изменялись.

**Сохранность:** не включать в этот commit прежние 196 строк PROGRESS, security-scan, `.claude`, `docs/coursework`, старую `docs/diploma` и `outputs`. В Git сохраняется компактный SYNTHETIC набор с хешами; 12-MB decisions остаётся в `.cache`. Рабочая ветка `codex/cafe-pilot-20261110` до этапа разошлась с origin/main на 13/16 commits; merge/force-push не выполняются. Проверка GitHub показала публичный repository, тогда как AGENTS запрещает публикацию публичного репозитория; push требует отдельного решения владельца.

## 11.11.2026 — кухня, вечернее планирование и приёмка интеграции

**DONE (исходники):** основной баланс готовых порций и причины потерь; стоимость рецептов; строгий POS-мастер; сроки годности; REAL-завершение обслуживания сегодня и прогноз на завтра; отзыв доказательств/устаревание; перенос неполного кассового CSV только в черновик; печатный отчёт по кухне; первый рабочий день без выдуманной истории; ручная форма начальных остатков с полным каталогом, точными строковыми количествами, guard, preview/commit/recovery и возвратом к сохранённой дате. Локальные commits: `fb46998`, `f168d7b`, `e3acc2c`, `b568a32`, `d32e3dc`, `15699b3` (перенос CSV), `4d35a56` (загрузка страниц), `cb99b09` (печать), `7e87fdf` (session fixture), `1ad448b` (первый рабочий день), `8601566` (fixture), `d8c18d0` (форма остатков); исходники сохранены, push не выполнялся. Исходные пользовательские незакоммиченные файлы сохранены.

**TESTED — сервер:** `DATABASE_URL=sqlite:///:memory: python -X utf8 -m unittest discover -s tests -p "test_*.py" -v`: **759 run / 758 PASS / 1 skip / 0 FAIL**, 1196.214 с (`.cache/night-final-python-full.log`). Этот полный запуск предшествует трём последним защитам переноса CSV; актуальный `test_day_close_transfer` **23/23 PASS**, 26.361 с (`.cache/night-transfer-independent-fixes.log`) проверяет в том числе единицы/валюту, итоговый предел 1000 строк и безопасную ошибку после лимита отображения ошибок. Наборы пересекаются, их числа не суммировать. Kitchen finalization **14/14 PASS**; request-local freshness cache **6/6 PASS**.

**TESTED — живые изолированные сценарии:** два primary сценария по **1/1 PASS** (закрытие/потери и прогноз/порции/закупка/утверждение/export); REAL/TEST вечерний HTTP/API/worker **1/1 PASS** (сегодня → завтра → ручной план → блокировка без точных завтрашних остатков → повторное открытие → changed freshness); новый перенос CSV **1/1 PASS**, 78.399 с, свежая REAL/TEST база, 0 operational rows до закрытия, 1 после, цена `1250.10`, audit без исходного CSV. Это не данные предприятия. Последний сценарий не использует worker. Отдельные результаты: `.cache/night-evening-live-result.json`, `.cache/night-evening-live-integrity.json`, `.cache/night-transfer-live-summary.json`.

**TESTED — web/mobile/исследование:** перенос CSV — **42 уникальных browser-сценария в совокупности focused запусков**, включая конкурентное изменение и старый идемпотентный receipt; отчёт печати **9/9 PASS**, печать перехвачена (физический принтер не проверялся). Route loading/error **8/8 dev + 8/8 production**, связанные account/tenant/route **23/23** после исправления ключей. Общий mock run: **274 run / 272 PASS / 2 FAIL**, 46.3 мин. Один отказ — гонка fixture истечения сессии (триггер сделан детерминированным), второй — начальный селектор при перегрузке хоста до проверяемого query change. Полные две затронутые suite после этого **17/17 PASS**, 2.0 мин; все 274 пройдены в совокупности запусков, не единый чистый прогон. Новый первый рабочий день: **10/10 PASS**; related run **64/65 PASS**, затем targeted **2/2 PASS** (все65 уникальных проверены в совокупности). Причина отказа design_journey — окно без mock-перехвата между unrouteAll и повторной установкой, два session GET получили500 от proxy. Fixture заменён на постоянный handler с изменяемым сценарием; **3/3 повторения PASS**. Mobile `npm run typecheck` PASS, `npm test` **13/13 PASS**. Исследование `python scripts/run_research.py` с отдельным output: **9 forecast + 36 procurement PASS**, 71.986348 с под нагрузкой; predictions/metrics/lines/requirements byte-identical с предыдущим запуском, в сценариях меняется только elapsed_seconds. Данные SYNTHETIC.

**TESTED — производительность и локальный запуск:** на fixture 20 прогнозов × 84 подтверждённых дня GET снизился с **10 112 до 536 SELECT** при request-local cache; время разных нагрузок не сравниваем. Сборка после разделения страниц: JS entry **387.66 kB / gzip118.43 kB** (прежде 863.58/246.01), PASS; после первого рабочего дня сборка **393.08 kB / gzip119.73 kB**, PASS28.65с (`.cache/night-first-week-build.log`), контракты обновлены. Итог после формы: **build PASS6.18с**, JS entry393.65/gzip119.93kB, Imports chunk75.63/gzip23.24kB (`.cache/night-count-final-build.log`). Контракты регенерированы; UI-copy **2/2 PASS**,0.265с. Рабочая SQLite: резервная копия → репетиция миграции → миграция `0013` → hash comparison всех **29 прежних таблиц**, **57 406 operational rows**, прежние пользователи/пароли, integrity/fk OK. Новая day_finalizations пустая. API /api/v1/health OK, /api/v1/ready ready, worker ready, web200; публичная страница входа открылась без ошибок браузера, без входа/operational mutations. `http://localhost:3000`; `.cache/night-local-verification.json`, `.cache/night-local-browser.json`.

**История отказов:** primary full658:656 PASS/1 skip/1 FAIL (OpenAPI ещё не обновлён), targeted после регенерации1/1; integration full729:727 PASS/1 skip/1 FAIL (не хватало UI-копии DAY_IMPORT_PERMIT_INVALID), исправление и targeted2/2, последующий full759 чистый. Первый широкий mock прогон остановлен после94 PASS без ошибок для снижения нагрузки; не считать полным. Следующий частичный прогон обнаружил сброс пароля при инициализации филиала: исправлено через error-only reset boundary, усилена проверка сохранения import receipt. Публичный smoke сначала использовал неверную подпись кнопки; проверка по фактическому заголовку прошла. Отказы не скрыты итоговыми результатами.

**TESTED — ручной остаток (итог):** основной mock browser **43/43 PASS**,6.5мин; финальные ошибки refresh/сохранённая дата/старые return/correction **9/9 PASS**,1.6мин. В совокупности44 уникальных сценария (12 новых+32 существующих), не единый44-case run. Ссылки/права/даты/параметры возврата **6/6 PASS**. Первый live REAL/TEST **1/1 PASS**,15.8с: preview0 рабочих записей, commit2 партии/2ревизии/1receipt, потерянный ответ восстановлен, точный повтор без дублей, конфликтный пакет0записей. Финальный новый live **1/1 PASS**,42.2с: из базы только со вчерашним остатком создан первый сегодняшний срез; ранее явно выбранная вчерашняя дата заменена сегодняшней через реальную кнопку возврата. В обоих0movements/anchors/ledgers/jobs/plans, ошибок браузера нет. Итоговые source review, TypeScript и diff checks PASS; source secret scan536 файлов/0 findings (`--no-report`, прежний пользовательский security-scan не менялся). Логи `.cache/night-stock-count-entry-{final,followup}.log`, `.cache/night-stock-count-entry-first-date-live-*`.

**DONE — локальный этап:** пользовательская задача завершена, исходники и проверенные результаты сохранены. Итоговые health/readiness/web HTTP200, все три рабочих процесса подтверждены по PID/start time; тестовые серверы остановлены. Реальные данные пользователя не использовались в испытаниях. **IN PROGRESS:** нет незавершённого функционала в запрошенном этапе. **TODO для следующего пилота:** получить добровольно предоставленный обезличенный CSV заведения и согласовать фактический процесс учёта. **NOT TESTED:** живой POS-коннектор, эффект/экономия предприятия, runtime PostgreSQL, native device, cloud/production deployment, физический принтер. Резерв лимита пользователя сохраняется; новые функции не начинаются.

## 10.11.2026 — пилот кафе / фастфуда: учёт кухни и стоимость рецептов (в работе)

**IN PROGRESS:** пользователь возобновил разработку и разрешил автономно добавлять полезные функции, сохраняя около 20% лимита аккаунта. Ветка `codex/cafe-pilot-20261110`; прежние незакоммиченные файлы сохранены. Главный сценарий — измеренный баланс готовых порций при закрытии дня и отчёт о потерях. Дополнительно — честная оценка ингредиентной стоимости по текущим предложениям и локальный калькулятор цены/упаковки/комиссии.

**DONE (исходники):** необязательные kitchen-факты в существующем JSON закрытия, баланс и причины, аудит исправлений, scoped отчёт с полнотой и исключением изменившихся продаж, web KK/RU и CSV; защита точного повтора после потерянного ответа, явное подтверждение удаления введённых фактов; read-only стоимость рецептов без выдуманных закупочных цен/роста/прибыли. Скрытый график загружается после открытия; известные предупреждения остаются при отказе API задач. Подробный контракт и границы — [CAFE_PILOT_20261110_RU.md](../docs/commercial/CAFE_PILOT_20261110_RU.md).

**TESTED (промежуточно):** новые kitchen API **10/10 PASS**, прежние close/review/tasks **32/32 PASS**, cost API **15/15 PASS**, изолированные базы. Связанные browser stage2 **75/77**, после исправления двух неоднозначных селекторов повтор печати **10/10 PASS** (77 уникальных сценариев пройдены в совокупности запусков). Первый kitchen browser **6/8**; оба отказа неоднозначного селектора status исправлены, расширенный повтор запущен. TypeScript PASS на промежуточном состоянии; снимок отчёта 390px KK просмотрен. Команды, длительности и логи — в документе этапа.

**NOT TESTED / TODO:** полная регрессия, итоговая сборка/контракты/OpenAPI, завершённая browser/live приёмка, coherent commits. REAL-контракт прогноза вечером на завтра остаётся отдельной незавершённой задачей. Рабочая база не использовалась для тестов, реальные данные и enterprise savings не заявляются.

## 20.10.2026 — облачный деплой: Supabase + Render + Cloudflare Pages (конфигурация)

**DONE:** `render.yaml` (Docker, Free, Frankfurt; `DATABASE_URL` и `ALLOWED_ORIGINS` вводятся в панели Render), `infra/render_start.sh` (воркер в цикле перезапуска + API на `$PORT`), `infra/Dockerfile.api` копирует скрипт, `apps/web/public/_worker.js` (Pages advanced mode: клиент + прокси `/api` на Render, тело буферизуется ради точного `Content-Length`), инструкция [DEPLOYMENT_CLOUD_RU](../docs/commercial/DEPLOYMENT_CLOUD_RU.md), тесты `tests/test_cloud_config.py` и `tests/pages_worker_check.mjs`.

**TESTED:** `test_cloud_config` 4/4 PASS; `node tests/pages_worker_check.mjs` PASS; `npm run build` PASS (`dist/web/_worker.js` в сборке). Живой прогон на Windows/SQLite: `sh infra/render_start.sh` (PORT=8123) + локальный эмулятор Pages с этим `_worker.js` — клиент 200, health 200, регистрация 200 с `HttpOnly` cookie `Path=/api`, без CSRF 403 `CSRF_INVALID`, без Origin 403 `ORIGIN_FORBIDDEN`, демо-данные 200 за 4,9 с, прогноз `hist_gradient_boosting_factors` выполнен воркером за 26 с. Первый прогон нашёл дефект (потоковое тело в прокси) — исправлен до коммита. Пик памяти: API ~228 МБ, воркер ~172 МБ (лимит Render Free 512 МБ).

**NOT TESTED / BLOCKED (владелец):** вход в Supabase, Render, Cloudflare и создание проектов; PostgreSQL через session pooler; сборка Docker-образа (Docker Desktop не запущен); настоящий workerd; память на Linux. Деплой не выполнен.

## 19.10.2026 — этап 2 сохранён по просьбе пользователя; работа остановлена

**DONE (исходники):** рабочий вариант дня с причинами/версиями/повторами; сверка прогноза и закрытого факта с историей исправлений; задачи и готовность данных; объяснения из сохранённого входного snapshot; миграция `0012` с тремя пустыми таблицами; web KK/RU. Это незавершённый этап, не release. Рабочая БД не изменялась.

**TESTED:** focused Python `test_working_plan test_day_close test_workday_migration test_forecast_review test_workday_tasks test_forecast_explanation` — **51/51 PASS**, 101.845 с, изолированные базы. `npm run build` PASS до последних небольших изменений ForecastReview. Контракты и OpenAPI обновлены.

**IN PROGRESS / NOT TESTED:** начатые 8 browser-сценариев остановлены по просьбе пользователя: завершились **1 PASS / 2 FAIL**, остальные не подтверждены. Причины отказов ещё не разобраны. Полная регрессия, повторная итоговая сборка, visual QA, PostgreSQL и рабочая миграция не выполнены. Уведомления о росте ошибки/цен ещё не добавлены; этапы 3–4 не начаты. **BLOCKED:** внешний аккаунт для будущей живой POS/Telegram-интеграции отсутствует; разработка остановлена пользователем, а не объявлена завершённой.

**Ограничение:** текущая REAL-политика дат не даёт создать прогноз до полуночи целевого дня. Исторические пересчёты и демонстрационные данные исключены из заблаговременной бизнес-оценки. Тестовые серверы 3100/8100 остановлены. Следующий шаг — разобрать два browser-отказа, закончить и проверить этап 2.

[Сценарий и точка продолжения](../docs/commercial/WORKDAY_REVIEW_RU.md). [Свидетельство проверок](../artifacts/verification/workday-review-20261019.json).


## 19.10.2026 — этап 0 (два дефекта) и этап 1 (закрытие дня с телефона)

**DONE, этап 0:**
- Регистрация: организация, администратор, филиал, профиль, аудит и сессия пишутся одной защищённой транзакцией. Регистрация того же email, проигравшая гонку, отвечает `409 EMAIL_EXISTS` и ничего не оставляет (раньше — необработанный `IntegrityError` на flush, 500).
- Модель с факторами: строка метрик выбирает факторы только по обучающим дням, итоговый прогноз — по всей истории до даты начала прогноза; оба выбора с числом дней и покрытием лежат в `metadata.factor_model` (`used/skipped` — итоговый, `evaluation` — для метрик). Пропуски остаются NaN. Код исправления написал фоновый помощник; я проверил и перезапустил тесты.
- FINAL_REPORT, CLOUD_HANDOFF и описание планов приготовления больше не называют печать «неподключённым черновиком» и используют имя Predas.

**DONE, этап 1:** закрытие бизнес-дня филиала (`/day-close`, миграция `0011`, `apps/api/day_close.py`, `apps/web/src/DayClose.tsx`) — подробности в README 7.5. Черновик хранит ровно введённое (пусто — неизвестно, ноль — подтверждённый ноль, «не предлагалось» — без строки продаж); закрытие полного дня пишет `daily_sales` через обычный импорт в одной транзакции со статусом; совпадающие факты не удваиваются, отличающиеся требуют причины; повторное открытие — с причиной; REAL-день закрывается после окончания, SYNTHETIC — на дате сценария.

**TESTED:**
- Новые тесты: `test_places` (гонка регистрации; на старом коде тест падал с необработанной ошибкой) — 12/12; `test_factor_selection` 5 + `test_day_factors` 10 + `test_engine` 16 — 31 OK; миграции с `test_closure_migration` — 59 OK; `test_day_close` — 11 OK (черновик и версии, повторы ключа, неполный день, атомарность при сбое внутри закрытия, закрытое заведение, конфликт и исправление с причиной, совпадающие факты без удвоения, свежесть расчётов, повторное открытие, роли/филиалы/организации, проверка строк и дат, правило REAL-даты).
- Полная Python-регрессия на изолированной SQLite — **588 OK (1 skip)**, 537 с.
- `npm run build` — PASS. Браузер: новый `day_close.spec.ts` (3) с затронутыми наборами — 32/32; **полный набор на итоговом коде — 200 PASS, 3 skipped, 0 FAIL за 23,2 мин, 5xx — 0**.
- Копия демо-БД, экран 390×844: закрытие дня по 12 блюдам заняло 34 действия (нажатия и ввод) и 7,3 с работы робота; время живого человека не измерялось. Горизонтальной прокрутки нет.

**NOT TESTED:** PostgreSQL для `day_closures` и закрытия дня; REAL-организация в браузере (правило даты проверено юнит-тестом); реальный телефон и время человека; Telegram и касса (этапы 4+). Время окончания и пополнения хранится, но модель его пока не использует.

## 19.10.2026 — незакоммиченная работа Codex перенесена в `main`

**DONE:** три части, лежавшие без коммита в основной папке, закоммичены без изменений поверх Predas-`main` (`4f61e74`): SYNTHETIC‑набор «Бауырдақ» (13.10), печатная форма сохранённого плана приготовления (Codex подключил её 15.10, сценарии не запускались) и казахское руководство пользователя. Руководство описывает интерфейс до переименования в Predas — экраны, кнопки и название нужно обновить. Контракт `design/tokens.json` дополнен стилем печати. Журнал объединился без конфликта: запись о наборе «Бауырдақ» стоит на своём месте по дате.

**TESTED (объединённый код):** `npm run build` — PASS; `test_ui_copy`, `test_package_release` — 12/12 OK; браузер на свежей SQLite‑фикстуре — `production_print`, `production_planning`, `production_navigation_guard`, `today_workflow`, `ux_planning_flow`, `planning_decision_design`, `planning_navigation`: 74 PASS, 1 skipped, 0 FAIL за 10,6 мин, 5xx — 0. Среди них 10 сценариев печати, которые раньше не запускались.

**NOT TESTED:** печать на реальном принтере и в браузерах кроме Chrome; сверка руководства с новым интерфейсом; полный браузерный набор после этих трёх коммитов не повторялся (полный набор 187/0 FAIL относится к `4f61e74`).

## 19.10.2026 — Predas: новое имя, логотип, светлый минималистичный интерфейс, профиль, демо-данные (ветка `forecast-factors`)

**DONE:**
- Имя **Predas** (pred-ict + «ас» — еда). Знак — строчная «p», чаша которой — пиала; выбран из четырёх концептов по читаемости в 16 px. Обновлены шапка, вход, загрузка, подвал, вкладка браузера (`favicon.svg`, заголовок), название API в OpenAPI, мобильное приложение (имя и шапка). Технические имена (`ASBOLJAM_*`, cookie, demo-почты, файлы БД, slug мобильного приложения) не менялись.
- Светлый минимализм: последний слой стилей `predas.css` — белые страницы, тёплые серые, один оранжевый акцент (бренд `#FF5A1F`, кнопки `#C2410C`, контраст 5,2:1), шрифт Onest с казахскими буквами (`@fontsource-variable/onest@5.3.1`), тёмных блоков больше нет: вход, «следующий шаг», нижняя панель и активные пункты — светлые. Контракт `design/tokens.json` теперь читает этот слой и разворачивает `var()`.
- Шапка: пять разделов **Бүгін · Болжам · Қойма · Сатып алу · Деректер** без номеров, поиск значком, заведение с городом, язык, меню аккаунта. Заголовки страниц совпадают с меню («Болжам», «Қойма», «Деректерді қосу»). Режим данных — тихая плашка вместо полосы.
- Профиль (`/profile`, `/settings` открывает его же): название, тип, город, часовой пояс, режим данных, счётчики меню/рецептов/поставщиков, история продаж и срез склада, города филиалов, доступ, сотрудники, пароль, журнал действий. Автоматические факторы дня перенесены со страницы «Данные» в свёрнутый блок «Болжам нені ескереді» профиля.
- Вход: светлая страница — форма слева, справа пример прогноза с пометкой «Мысал», кнопка «Тіркелу» на виду.
- Пустой тестовый (синтетический) кабинет начинается с выбора «Демо-деректермен көру» или «Өз деректеріңізді жүктеу». `POST /api/v1/demo-data` (`apps/api/demo_data.py`): только admin синтетической организации без каких-либо записей, кроме филиала; один филиал KZ-демо по типу заведения переносится на филиал кабинета, календарь, закат и ауызашар пересчитываются для его города, всё проходит обычные проверки импорта, одна транзакция и аудит `demo_data.loaded`; повтор или параллельная загрузка — 409. Без города кнопка предлагает выбрать его в профиле. REAL-организации демо не получают и видят прежний пустой день.
- `scripts/record_demo_video.mjs` — запись демо-видео с подписями и курсором (только на копии демо-БД).
- `docs/PRODUCT_IDEAS_RU.md` — 20 доработок по ценности для клиента с источниками.

**TESTED:**
- Полная Python‑регрессия на изолированной SQLite — 567 OK (1 skip), 362 с. Новые `tests/test_demo_data.py` (10): 8 сервисных тестов написал помощник (проверены и приняты), 2 HTTP‑теста мои — регистрация → демо → повтор 409 → одна запись аудита; менеджер 403, непустая организация 409.
- `npm run build` (TypeScript + Vite) — PASS. Мобильное приложение: `npm run typecheck` и `npm test` — 13/13 PASS (зависимости через ссылку на `node_modules` основной папки).
- Браузер, свежая SQLite‑фикстура: целевые 9 наборов — 51 PASS / 6 FAIL. Причины исправлены: переключатель языка был скрыт на телефоне; у кнопки языка пропало имя «ҚАЗ»; «С чего начать» появлялся в REAL‑кабинете; тесты ждали защищённый запрос на странице «Данные», где каталога факторов больше нет; живой тест пустого кабинета ждал старый пустой день. Повтор шести наборов — 47/48, после правки «сначала выберите город» — **полный набор 187 PASS, 3 skipped, 0 FAIL за 18,5 мин, 5xx в API — 0** (включая новый `predas_shell.spec.ts`).
- Копия демо‑БД (не рабочая): регистрация → «С чего начать» → демо‑данные 5,0 с → прогноз 13,9 с (300 порций по 12 блюдам). Видео записаны на отдельной копии: `predas-demo-ru.webm` 3:34 и `predas-demo-kk.webm` 3:45, 1280×720, VP8; файлы в игнорируемой `.cache/demo-video`, в Git не добавлялись. Для записи установлен компонент ffmpeg Playwright (`npx playwright install ffmpeg`).
- OpenAPI пересобран (название Predas, `/api/v1/demo-data`), `design/tokens.json` — из `predas.css`.

**NOT TESTED:** PostgreSQL для загрузки демо; сборка APK и устройство с новым именем; Safari/iOS; вычитка казахских текстов носителем языка; MP4‑версия видео (у компонента ffmpeg Playwright нет кодека H.264).

## 19.10.2026 — все города Казахстана, погода из интернета, регистрация (ветка `forecast-factors`)

**DONE:**
- Справочник 31 города РК (`apps/api/cities.py`) с координатами и IANA‑зоной; переход страны на UTC+5 с 01.03.2024 учитывается через `zoneinfo`.
- Официальный календарь 2024–2026 и каникулы до весны 2027 в `apps/api/kz_calendar.py` (2026: перенос Дня Конституции на 15 марта, Рамадан 19.02–19.03, Ораза айт 20.03, Курбан айт 27.05). За пределами известного периода коды не пишутся.
- `apps/api/factor_builder.py`: календарь, закат и ауызашар для любого города; для Кызылорды совпадает с демо‑файлом поштучно.
- `apps/api/weather.py`: Open-Meteo — архив выпущенных прогнозов для прошлых дней, свежий прогноз на сегодня и 15 дней вперёд; пропуски остаются пропусками; ключ из `WEATHER_API_KEY` не логируется и не возвращается.
- Миграция `0010`: пустая таблица `branch_profiles` (город и тип заведения филиала). Admin задаёт город в «Настройках»; демо seed ставит Кызылорду трём демо‑филиалам, только если профиля нет.
- `POST /factors/fill`: автозаполнение факторов по городу филиала создаёт обычный предпросмотр импорта `day_factors` (append) только для отсутствующих пар (дата, фактор); сохранение — после подтверждения пользователем. На «Данных» — блок автозаполнения и прогноз погоды на 7 дней.
- Регистрация: кнопка «Тіркелу / Регистрация» на экране входа; название, тип заведения, город, email, пароль ≥12, согласие на тестовый режим. Создаёт организацию `synthetic_only`, один филиал с городом и admin; аудит `tenant.registered` без email; 5 попыток в час с одного адреса (хранится только хеш), проверка Origin; по умолчанию включена только в local.

**TESTED:**
- Новые `tests/test_places.py` (11) и `tests/test_profile_migration.py` (4: апгрейд с 0009 сохраняет строки и не присваивает город, откат при сбое, конкурентные миграции, чужая таблица не перезаписывается) — PASS. Тесты прежних миграций обновлены под 0010.
- Полная Python‑регрессия на изолированной SQLite — 557 OK (1 skip), 422 с. После неё одна правка проверки «пароль похож на email» (локальная часть короче 4 символов не проверяется) — `test_places` + `test_profile_migration` повторно 15/15 OK.
- `npm run build` — PASS.
- На копии демо‑БД вручную (не на рабочей): регистрация «Астана кофе үйі» открыла кабинет и показала живой прогноз погоды Астаны на 7 дней; в настройках видны города демо‑филиалов; автозаполнение для филиала Кызылорды предложило 732 новые строки осадков (архивные прогнозы 01.01.2024–01.01.2026).
- Браузер на свежей SQLite‑фикстуре: 9 затронутых наборов и новый `registration_places.spec.ts` — 59 PASS / 2 FAIL за 11,2 мин, 5xx в API — 0. Падения: (1) мой тест ждал начало периода 01.01.2024, а компонент отнимал 730 дней и из‑за високосного 2024 давал 02.01.2024 — теперь берётся тот же день двумя календарными годами раньше; (2) `account_security` «late password success cannot sign out a newer login»: открытие «Деректер» сразу делает защищённый запрос (каталог факторов), и его 401 опережал клик по «Сатылым» — гонка в тесте; тест теперь ждёт окончания сессии сразу после открытия «Деректер». Заодно город филиала на странице данных запрашивается один раз, а не двумя блоками. Повтор `registration_places`, `account_security`, `forecast_factors` на новой фикстуре — 11/11 PASS, 5xx — 0. Полный браузерный набор на итоговом коде не повторялся.

**NOT TESTED:** PostgreSQL для миграции 0010; подтверждение email (не реализовано, поэтому в production регистрация выключена); коммерческий ключ Open-Meteo; влияние реальной погоды на точность (продажи синтетические); мобильное приложение (регистрации и городов там нет).

## 18.10.2026 — прогноз по 20 факторам дня (ветка `forecast-factors`)

**DONE:** реестр 20 факторов (`apps/api/factors.py`): 17 импортируются необязательной десятой схемой `day_factors` (дата, филиал, код, значение), 3 считаются из продаж (цена к средней за 28 дней, запланированная акция, доля дней «блюдо закончилось» за прошлую неделю). Импорт проверяет код и диапазон (флаги 0/1, минуты 0–1439, температура −60…60); менеджер импортирует и исправляет факторы как другие дневные данные. Четвёртая модель `hist_gradient_boosting_factors` — тот же HGB с факторами того же дня; факторы известны заранее, строки после дня прогноза не читаются. Фактор используется только при значении на день прогноза и покрытии ≥90% дней обучения, иначе пропускается с причиной; цена на день прогноза — последняя известная, акция без плана — отсутствует (допущения записаны в результат). Три модели по истории, их метрики и `run_research.py` не изменились; модель с факторами оценивается четвёртой строкой на тех же 28 днях, только если у филиала есть пригодные факторы. Прогнозы, прочитавшие факторы, фиксируют их в `input_lineage`; API отказывает `DAY_FACTORS_REQUIRED`, если факторов нет. `GET /api/v1/factors` показывает каталог и покрытие филиала. Веб: модель в выборе способа расчёта, каталог «20 датасетов» на «Данных» (пустые датасеты видны как пустые), лист «Факторы прогноза» в карточке прогноза (использованы / не использованы с причиной / допущения), импорт `day_factors`. Демо `data/kz/day_factors.csv` (28 725 строк) строится генератором без случайных чисел; продажи и прежние файлы не изменились:
- праздники и переносы — официальный список и Новый год 2026;
- Рамадан и Ораза айт — ДУМК;
- каникулы — приказы Минпросвещения 2023/24–2025/26 (проверены по публикациям);
- закат и ауызашар — астрономический расчёт для Кызылорды;
- температура и `is_open` — из календаря;
- дни зарплаты — демо‑допущение.

Осадков, поездов и заполненности БЦ в демо нет.

**TESTED:**
- Прямой прогон движка на KZ‑демо (тест 04–31.12.2025), MAE HGB по истории → HGB с факторами: филиал 1 — 5,45 → 5,19; филиал 2 — 4,20 → 3,61; филиал 3 — 6,14 → 5,90. Это поиск эффектов, заложенных генератором синтетических данных, а не доказанная польза на реальных продажах.
- Новые unit‑тесты `tests/test_day_factors.py`, расширенные `test_kz_demo_data`, `test_import_parser`, `test_ui_copy` — PASS.
- Полная Python‑регрессия на изолированной SQLite — 542 OK (1 skip).
- `run_research.py` — метрики и сценарии закупки совпали с прежними; изменились только времена и хеши кода.
- TypeScript и `npm run build` — PASS.
- Браузер: 9 затронутых наборов на свежей фикстуре: 66 PASS / 7 FAIL за 22,9 мин (свободно ~0,8 ГБ памяти; прогноз в воркере шёл 1,5–2,5 мин вместо 12 с). 2 падения — мои тесты: формат числа и первый защищённый запрос теперь на странице «Данные». После правки повтор 7 упавших — 9 из 10 PASS, оставшийся (сводка «Сегодня» дольше 15 с под нагрузкой) — отдельно 1/1 PASS, включая полный сценарий вход→CSV→прогноз→закупка→утверждение→экспорт. Новый `forecast_factors.spec.ts` — 2/2 PASS. Полный браузерный набор на итоговом коде не повторялся.

**NOT TESTED:** PostgreSQL; реальные данные заведения (выигрыш точности не измерен); мобильное приложение: прогнозы там только просматриваются, код модели выводится как есть, лист факторов не показан.

## 18.10.2026 — свой кабинет у каждого заведения; рецепты карточками

**DONE:** аккаунт заведения (роль manager, ровно один филиал) входит сразу в свой кабинет: в шапке рядом с логотипом название заведения, выбора филиала нет, все запросы по-прежнему ограничены проверками API по филиалу. Переключатель кабинетов остался только у аккаунта организации с несколькими филиалами — на том же месте, вместо выпадающего списка в правой части шапки. В меню аккаунта — кабинет, организация и число доступных филиалов. Локальный demo seed создаёт по одному управляющему на филиал (`branch-<id>@asboljam.local`) с паролем из `DEMO_PASSWORD`; существующие аккаунты и пароли не меняются, `--no-branch-accounts` отключает создание. Новой роли, миграции и правил доступа нет. Рецепты — сетка карточек блюд с нетто-составом порции, полная таблица с выходом и версией открывается листом.

**DONE (локальная установка):** перед первым запуском ветки на `data/asboljam-kz.sqlite` снята резервная копия штатным `scripts/backup_db.py` (`backups/asboljam-kz-before-cabinets-20261018.sqlite`, ignored); seed добавил `branch-1/2/3@asboljam.local` для «Вокзал маңындағы асхана», «Бизнес-орталықтағы кафе», «Отбасылық мейрамхана».

**TESTED:** новые unit-тесты seed (кабинет на каждый филиал один раз, область manager=[филиал], пароль, безопасный адрес) PASS; полная Python-регрессия на изолированной SQLite — 531 тест OK (1 skip), 328,8 с; TypeScript PASS; скриншоты 1440 px (branch-1, администратор) и 390 px (branch-3); полный браузерный набор на свежей фикстуре: 172 PASS / 8 FAIL / 3 skipped (41,4 мин при сильной нагрузке ноутбука, 5xx — 0). 4 падения — тесты ещё ждали список филиалов у аккаунтов с одним филиалом (переведены на название кабинета), 4 — таймауты/гонки под нагрузкой; повтор всех 8 (9 случаев) на свежей фикстуре — 9/9 PASS, включая полный сценарий вход→CSV→прогноз→закупка→утверждение→экспорт, REAL TEST и исправление импорта.

**NOT TESTED:** PostgreSQL, нативное приложение (у него свой выбор филиала, не менялся), реальные устройства.

## 18.10.2026 — новая структура интерфейса (ветка `redesign-mobbin`)

**DONE:** структура веба переделана без смены цветов и шрифтов предыдущего шага. В шапке четыре шага рабочего дня (Бүгін, Күн жоспары, Қалдықтар, Сатып алу); «Деректер» и настройки — инструменты рядом, Ctrl+K открывает палитру команд, выход — в меню аккаунта; левая панель осталась только мобильным меню. Вторичное (история, прошлые расчёты, «почему столько», технические сведения, график и метрики прогноза, цены поставщика) открывается листом из ряда чипов под заголовком вместо правой колонки и стопки аккордеонов; одновременно открыт один лист, Esc закрывает верхний, фокус уходит в лист и возвращается на чип, Tab не выходит под затемнение. Расчёт прогноза и закупки — одна строка; утверждение — закреплённая нижняя панель; сохранённый результат дня — одна строка. «Сегодня»: блок внимания (главный шаг и остальные задачи с пояснениями) → четыре этапа с состоянием, пояснениями и действиями, даты данных → последний известный день (спарклайн с разрывами на пропущенных днях, пустое состояние). Остатки — полка карточек по ингредиенту и единице (кг и л не смешиваются, просроченные партии показаны, но в «годный остаток» не входят, сумма десятичных строк точная), таблица партий — переключателем; поставщики — карточки, цены листом; продажи — график и показатели, строки за раскрытием, пустой период виден сразу. Неизменные исходные данные — строка статуса; изменённые/неизвестные — прежняя карточка с предупреждением. E2E-тесты переведены на новую разметку с тем же смыслом.

**TESTED:** TypeScript и `npm run build` PASS. Полный браузерный набор на свежей SQLite-фикстуре (серверы из ветки): 172 PASS / 8 FAIL / 3 skipped, 25,9 мин, 5xx в API — 0. Причины 8 падений исправлены (пустые состояния графика и продаж, лист поверх следующих действий, удалённые хлебные крошки); повтор затронутых наборов: затронутые 13 наборов — 116 PASS / 2 FAIL; после правки мобильного меню (выбор открытой страницы закрывает меню) и теста остатков — 46/47, затем workflow+«Сегодня» 20 PASS и 2 падения из-за сна ноутбука (ERR_NETWORK_IO_SUSPENDED, таймаут расчёта), повтор этих двух — 3/3 PASS (включая полный сценарий вход→CSV→прогноз→закупка→утверждение→экспорт). Полный набор на итоговом коде этого шага не повторялся. Ревью новых компонентов отдельным агентом: найденные ошибки (Esc сразу всех листов, фокус, залипший фильтр полки, Enter в палитре) исправлены.

**NOT TESTED:** нативное приложение, PostgreSQL, реальные устройства и экранные читалки; визуальная проверка — только скриншоты 1440 px и мобильные тесты набора.

## 15.10.2026 — черновик и незавершённое сохранение защищены от переходов

**DONE:** единая проверка меню, смены филиала, добровольного выхода и назад/вперёд. Черновик можно отменить только явно; выполняющееся или неопределённое сохранение сохраняет исходную команду и ключ повтора. Успешная квитанция снимает защиту, включая ответ во время возврата истории. Принудительный401 очищает сессию и имеет приоритет над отложенным переходом. Экраны читают параметры принятого маршрута, поэтому временный адрес во время отклонённого Back не подменяет выбранный вариант. Диалог KK/RU доступен с клавиатуры и на узком экране.

**TESTED:** focused guard **15/15 PASS**, связанные production/list-scroll/workday/CSV-return **29/29 PASS**; финальный TypeScript и генерация контрактов PASS. Сборка до последней правки возврата на `/` — PASS; повтор после этой правки не выполнялся: пользователь попросил остановиться, автоматическая проверка отклонила запуск. Последняя правка покрыта focused browser и TypeScript. Четыре снимка диалогов; desktop dirty и mobile uncertain просмотрены. [Команды, история отказов и границы](../artifacts/verification/production-navigation-20261015.json).

**ОСТАНОВЛЕНО ПО ПРОСЬБЕ ПОЛЬЗОВАТЕЛЯ:** дальнейшие работы и локальные API/worker/web остановлены. Печатный лист сохранён как неподключённый черновик в `docs/drafts/production-print`; его девять подготовленных сценариев не запускались и не входят в обычный test discovery. Следующий шаг при явном возобновлении — прочитать README черновика, подключить и проверить печать.

**ОГРАНИЧЕНИЯ / NOT TESTED:** защита относится к редактору приготовления; принудительное закрытие/перезапуск/выключение может потерять команду из памяти. Для старой записи без доступного индекса предусмотрена явно обозначенная замена адреса; неизменная история в этой исключительной ветке не обещается. Другие браузерные движки, production, реальные предприятия, native/APK и PostgreSQL этим этапом не проверены; backend/schema не менялись, полный Python-набор не повторялся. Финальная повторная сборка и печать не проверены из-за остановки.

## 15.10.2026 — «Сегодня» сохраняет выбранные порции при продолжении работы

**DONE:** повтор отклонённой и пересчёт устаревшей закупки, переход к остаткам и загрузка складского CSV сохраняют проверенный `production_plan_id`. Проверяются ID, филиал, дата и исходный прогноз. Если ручное основание отсутствует или не совпадает, показывается предупреждение с переходом к исходной закупке; незаметной подмены прогнозом нет.

**TESTED:** focused browser **16/16 PASS**, включая прежние сценарии «Сегодня», прямые и складские переходы, отсутствующее/чужое основание; TypeScript PASS. Сборка прямого исправления PASS (JS591.97kB/gzip171.94); финальное расширение ссылок дополнительно проверено TypeScript и browser. Генерация контрактов PASS. [Свидетельство и точные границы проверок](../artifacts/verification/production-today-basis-20261015.json). Полная Python/browser-регрессия предыдущего этапа не повторялась: изменение только в формировании веб-переходов.

**IN PROGRESS:** отдельная защита несохранённого/неопределённого сохранения при глобальной навигации. **NOT TESTED:** production, реальный бизнес, APK и PostgreSQL; предыдущие ограничения сохраняются.

## 14.10.2026 — сохраняемый план приготовления реализован и проверен

**DONE:** управляющий сравнивает прогноз и собственные целые порции, сохраняет именованный вариант с причиной, затем переносит его через проверку остатков в закупку. Вариант неизменяемый: исправление создаёт новый документ, исходный прогноз и прежние утверждённые выгрузки сохраняются. Несохранённые изменения блокируют прямое продолжение, переключение варианта и локальный переход к рецептам до сохранения/явной отмены; общего guard для всей навигации нет. Закупка показывает выбранное человеком основание и сохраняет явное утверждение. Сам план приготовления не списывает склад и не отправляет заказ поставщику. API: роли/организация/филиал, свежесть, идемпотентность, worker fencing; migration0009 добавляет две таблицы. [Контракт и сценарий](../docs/commercial/PRODUCTION_PLANS_RU.md).

**TESTED:** полная Python-регрессия — **528 PASS +1 POSIX skip** (529 случаев,271.506с); новые API/worker/solver/migration20/20, прежние migration/worker/lineage111/111. Полный browser — **156 PASS +3 opt-in skip**,0failed/flaky; три пропущенных live-сценария прошли отдельно на свежих базах, новый production дополнительно проверен в SYNTHETIC/DEMO и искусственном REAL/TEST. Это159 уникальных сценариев в совокупности запусков, не единый159/159. Финальные focused browser30/30, copy2/2, генерация контрактов и build PASS. Для200 порций проверены20kg потребности и закупки10000/8000₸ в двух фикстурах; новый вариант0 не меняет предыдущий прогноз/утверждённый CSV и не проводит склад. Шесть снимков1440/390px без overflow/pageerror; просмотрены desktop-редактор, mobile-вариант и mobile-утверждённая закупка. [Команды, длительности, хеши и история попыток](../artifacts/verification/production-planning-20261014.json).

**DONE / TESTED (локальная установка):** рабочая `data/asboljam-kz.sqlite` обновлена0008→0009 после резервной копии и успешной репетиции на копии: все23 прежние таблицы совпали по содержимому, новые таблицы пусты, integrity/FK OK. Копия: `backups/pre-production-0009-20261014T182205946369Z.sqlite`, в Git не добавлена. Сайт `http://localhost:3000` и API работают; прежний пароль сохранён. Проверочные сервисы остановлены. [Свидетельство миграции](../artifacts/verification/production-main-migration-20261014.json). Исходники сохранены и отправлены в `origin/main`: backend`c64d401`, web`9592c52`; итоговый коммит этапа добавляет отчёты.

**BLOCKED:** проверка нового контракта на PostgreSQL — Docker daemon недоступен, тесты не запустились. **NOT TESTED:** production, реальный бизнес/UX-пилот, native/APK/устройства, новый ZIP. Полный research не повторялся: обучение/прогнозирование не менялись. Vite предупреждает о JS590.12kB (gzip171.50), CSS94.07kB (gzip17.45). **TODO:** отдельный сценарий исполнения кухней, общий guard навигации и проверка PostgreSQL; это не заявления о production-ready продукте.

**ЗАМЕЧАНИЕ О СРЕДЕ:** ранний тестовый импорт `apps.api.main` без явного `DATABASE_URL` применил0009 к отдельной прежней `data/asboljam.sqlite`; новые таблицы пусты. Непосредственной pre0009 копии для неё нет, полное сравнение старого содержимого не заявляется. Это произошло до описанного выше безопасного обновления действующей `asboljam-kz.sqlite`. Последующие тесты/OpenAPI выполнялись с явными изолированными базами. Ранние sandbox-ошибки и неудачный селектор кнопки входа не засчитываются как PASS. Работы локальные; Cloud не запускался.

## 14.10.2026 — UX вокруг рабочего дня управляющего

**DONE:** реализованы пять основных разделов: Сегодня, План дня, Остатки, Закупки, Данные и анализ; настройки/аудит вынесены в управление. Сегодня показывает предупреждения и задачи раньше плана и аналитики. Прогноз ведёт к проверке запасов и закупке; склад разделён по действиям. Вложенные рецепты/поставщики сохраняют открытый расчёт внутри пользователя, роли и филиала. Подтверждённый CSV возвращает к нужному шагу с прежним прогнозом только для того же филиала. Старый прогноз вне первых 200 записей загружается отдельно; чужой/недоступный ID не подменяется первым результатом. Таблицы, KK/RU, предупреждения и явное человеческое утверждение сохранены. [Карта и сценарий](../docs/design/TASK_WORKFLOW_RU.md).

**TESTED:** `npm run build` PASS: JS 568.28 kB (gzip 165.77), CSS 91.56 kB (gzip 17.05); Vite предупреждает о JS >500 kB. `python scripts/generate_contracts.py` PASS. `python -X utf8 -m unittest discover -s tests -p test_ui_copy.py -v` — 2/2 PASS. Focused browser: Сегодня 7/7, планирование/решение/возврат 23/23, склад 32/32 и повтор mobile/date 2/2, навигация/дизайн 10/10 PASS.

**TESTED (регрессия):** общий `npx playwright test --reporter=list,json --output=.cache/ux-full-results` — **134 PASS, 6 FAIL, 2 предусмотренных skip**, 489.882 с. Шесть отказов — старые селекторы предупреждений и раскрываемой истории/графика. Исправлены только тесты, утверждения бизнес-условий и прав сохранены. Повтор `real_data_context`, `sessions_imports`, `tenant_onboarding`, `tenant_onboarding_live`, `workday_import_return` — **31/31 PASS**, 62.538 с, включая все шесть отказов и пять новых CSV-return сценариев. Отдельно на свежих базах `ASBOLJAM_STOCK_E2E=1 ... stock_ledger_live.spec.ts` — **1/1 PASS**, 19.850 с; `ASBOLJAM_STOCK_ANCHOR_E2E=1 ... stock_count_anchors_live.spec.ts` — **1/1 PASS**, 29.248 с. Все **147 уникальных сценариев** прошли в совокупности этих прогонов; единого чистого запуска 147/147 не было. Код приложения после `ed5a778` в этих повторах не менялся. Проверены реальные локальные HTTP/worker, CSV → продажи → прогноз → остатки/закупка → решение человека → аудит → экспорт, коррекции/свежесть и неизменность старого утверждённого экспорта. REAL/TEST означает искусственную contract fixture, не реальные бизнес-данные.

**TESTED (визуально и review):** 40 снимков десяти разделов KK/RU при 1440/390 px и 10 финальных снимков пяти ключевых экранов; overflow/pageerror отсутствуют. Основные desktop/mobile экраны просмотрены визуально. Независимое read-only ревью не нашло actionable-проблем в UX и адаптациях тестов. `git diff --check` PASS; полный secret scan — 396 файлов, 0 находок; промежуточные staged scans — 0. [Подробное свидетельство с командами и историей попыток](../artifacts/verification/ux-workday-20261014.json).

**ИСТОРИЯ ИСПРАВЛЕНИЙ:** восстановлены случайно удалённые импорты двух иконок входа до окончательной сборки и успешных login-тестов; обновлены селекторы раскрываемых блоков; исправлен baseURL только у вспомогательного screenshot-скрипта. Заблокированная sandbox попытка localhost и прерванный ранний login-прогон не считаются успешными.

**NOT TESTED:** реальный бизнес-пилот/UX-исследование, production, APK/устройства, аппаратный screen reader, новый release ZIP. Полный Python/research/PostgreSQL/native-набор не повторялся: API, формулы, схемы БД и native-клиент здесь не менялись. «План дня» — прогноз порций, отдельного редактируемого производственного документа пока нет.

**IN PROGRESS:** работ в рамках этого UX-этапа не осталось. **TODO:** оценка с реальными управляющими и отдельное развитие производственного плана. **BLOCKED:** для выполненного локального UX-этапа нет. Проверочные API/worker/web остановлены; тестовые базы/сессии/скриншоты в ignored `.cache`; пользовательская БД не затронута.

**GIT:** навигация/задачи `76b8665` и основные экраны `ed5a778` проверены и отправлены в `origin/main`; заключительный коммит сохраняет адаптации регрессии, новые CSV-return тесты и документацию. Посторонний комплект «Бауырдак», `docs/user-guide` и `.claude` не включены в эти коммиты.

## 13.10.2026 — редизайн веба по Nory-направлению

**DONE:** по [Word-промпту](../docs/design/AsBoljam_Design_Prompt_RU.docx) реализованы сливовая оболочка, бумажная рабочая область и лавандовые акценты. Вход объясняет продукт; меню сгруппировано по задачам. Главная выводит следующее действие по фактическим данным/датам/свежести. Импорт получил понятные девять схем, этапы, подсказки и ошибки. Продажи: день/период, график, все страницы выбранного периода, явные пропуски и нули. Прогноз: крупный результат, график и раскрываемые метрики. Закупка: группы поставщиков, стоимость, дефицит и контекст решения; сведения об утверждении из точного события аудита. Склад, рецепты, отчёты, настройки и аудит переработаны. KK/RU сохранены. Мобильное меню управляет фокусом, Escape и Tab. Возврат из деталей сохраняет фильтр и позицию своего списка; смена филиала/пользователя и ввод во время ожидания отменяют восстановление. API, формулы, модель, данные пользователя и native-клиент не менялись. [Описание и принятые адаптации](../docs/design/IMPLEMENTATION_RU.md).

**TESTED:** `npm run build` PASS (TypeScript без ошибок; Vite предупреждает о JS 529.53 kB, gzip 156.69 kB). `python scripts/generate_contracts.py` PASS. Итоговый `npx playwright test`: **115 PASS, 1 timeout/FAIL, 2 предусмотренных skip, 0 flaky**; единственный отказ отдельно повторён **1/1 PASS** без изменения кода; отдельно на свежих базах складские live **1/1 PASS + 1/1 PASS**. Все 118 сценариев прошли в совокупности отдельных прогонов; единого полностью чистого запуска 118/118 не было. В финальном общем прогоне восстановление задания получило timeout после аномальной паузы 46.8 минуты; причина паузы не подтверждена, повтор без правок прошёл. Общий набор повторён после изменений общей навигации, продаж и блока решения; складская логика не менялась. Реальные локальные HTTP/worker-сценарии проверили CSV → прогноз → закупку → утверждение → аудит → экспорт, коррекцию/свежесть, HGB, роли, конфликты версии, пароли, REAL/TEST. Новые проверки: решение/возврат 14/14, обзор продаж 7/7. Проверены 5 сценариев дизайна, 360/390/768/1024/1440 px, 40 снимков рабочих страниц KK/RU и пять финальных снимков главной/продаж/решения. Визуально проверены основные desktop/mobile экраны. `git diff --check`, full/staged secret scan — без находок. [Машиночитаемое свидетельство и история попыток](../artifacts/verification/web-redesign-20261013.json).

**ИСТОРИЯ ПРОВЕРОК:** первый общий набор дал 94 PASS / 1 FAIL / 2 skip: REAL-учётная запись была от другой тестовой базы. Повтор с новой fixture выявил устаревший селектор прогноза и включение подсказки в доступное имя бюджета; исправлены, REAL-поток прошёл. Первый stock запуск ошибочно использовал REAL-даты для SYNTHETIC-сценария; верная fixture прошла, добавлена ранняя проверка типа. Первый count-anchor стартовал до готовности Vite, повтор прошёл. Один новый mock-тест требовал `combobox` вместо `getByLabel`; после исправления 14/14. Эти попытки не считаются успешными. Sandbox блокировал localhost/realpath; браузер, build и Git выполнялись с одобренным расширением доступа.

**NOT TESTED:** бизнес-пилот, production, APK/физические устройства, аппаратный screen reader, UX-исследование. Полный Python/research/PostgreSQL/native-набор заново не запускался: эта задача меняла только веб. Обзор продаж не является автоматической проверкой готовности 84-дневной истории; ограничения описаны в интерфейсе. Универсальная боковая панель строк не вводилась: подробные результаты остаются отдельными страницами с возвратом в список.

**IN PROGRESS:** текущие работы и проверки завершены. **BLOCKED:** внешних блокеров для этого веб-редизайна нет. Проверочные API/worker/web остановлены. SQLite в ignored `.cache`, рабочая база из `.env` не затронута; скриншоты и сессии/трассы не включены в Git.

**GIT:** промпт `e2dbea3`, оболочка/главная `1fac7b5`, рабочие экраны `aba635b`, регрессионные селекторы `7fc8303`, доступность бюджета `c22aa29`, обзор продаж/решение/возврат `377eb9d` — каждый блок отправлен в `origin/main` после проверки. Этот заключительный коммит добавляет документы и результаты.

## 13.10.2026 — единый Word промпт для редизайна веб интерфейса

**DONE:** [AsBoljam_Design_Prompt_RU.docx](../docs/design/AsBoljam_Design_Prompt_RU.docx), 23 страницы после переработки по пожеланию пользователя. Основной визуальный референс — [Nory](https://www.nory.ai/) и [Business Intelligence](https://www.nory.ai/product/business-intelligence), просмотрены в браузере 13.10.2026. Прежняя зелёно белая концепция отменена: сливовая оболочка, бумажная рабочая область, лавандовые акценты, крупные заголовки и разные композиции рабочих экранов. В Word добавлены ссылки, правила адаптации и авторская схема главной страницы. Сохранены подробные требования к компонентам, сценариям, локализации, мобильному вебу, доступности, состояниям и приёмке; ограничения дат, источников, прогноза, склада и утверждения не изменены. Это задание на будущую реализацию редизайна, а не заявление об изменении приложения.

**TESTED:** bundled Python `.cache/design-prompt/build_prompt.py` — DOCX создан, модуль `.cache/design-prompt/nory_direction.py` обновляет направление и рисует собственную схему интерфейса. Штатный `render_docx.py` недоступен из-за отсутствия LibreOffice; проверка выполнена через скрытый собственный экземпляр Microsoft Word (`.cache/design-prompt/render_word.ps1`) и bundled Python/Poppler (`python -X utf8 .cache/design-prompt/render_pdf.py`). Финальная версия: 23 страницы, все PNG визуально проверены; обрезаний, наложений и дефектов таблиц нет. Проверено отсутствие старых зелёных брендовых указаний и переноса функций Nory в обещания AsBoljam. Word после экспорта закрыт. Предыдущая версия, промежуточные PDF/PNG и генератор находятся в ignored `.cache`.

**NOT TESTED:** реализация нового дизайна и UX с реальными пользователями. Код приложения и данные не менялись; API/worker/web не запускались, regression и mobile проверки для создания документа не выполнялись. Commit/push в этой задаче не выполнялись.

## 13.10.2026 — SYNTHETIC CSV для филиала «Бауырдак»

**DONE:** отдельный комплект [examples/bauyrdak_synthetic](../examples/bauyrdak_synthetic/README_RU.txt) и [ZIP](../examples/bauyrdak_synthetic.zip): 9 операционных CSV, 412 строк; филиал `bdk26_branch_01`, 3 блюда, 8 ингредиентов, 2 учебных поставщика. По 92 непрерывных дня продаж (2025-10-01—2025-12-31), target/snapshot 2026-01-01. Все ID новых справочников/партий имеют ASCII-префикс `bdk26_`; legacy `recipe_version=KZ_2024_1` сверена с текущим `data/kz`. В комплекте инструкция на русском и [verification.json](../examples/bauyrdak_synthetic/verification.json). Код приложения, действующая БД, API/worker/web не менялись; Git commit/push не выполнялись.

**TESTED:** `node .cache/bauyrdak-csv-20261013/build.mjs` (bundled Node + Artifact Tool) — 9 CSV, побайтовые значения, визуальная проверка 9 образцов; `.venv/Scripts/python.exe -X utf8 .cache/bauyrdak-csv-20261013/verify_bundle.py` — PASS: текущий parser, точные схемы/строковые ID/Decimal/единицы/даты, непрерывность и ссылки, import_service preview→commit для всех файлов на двух SQLite-fixtures только в памяти (пустая SYNTHETIC-организация и копия исходных `data/kz`), прежние demo-строки неизменны, глобальный `apps.api.main` не импортирован. `seasonal_naive_7`: плов 50, қуырдақ 29, бауырсақ 61; point закупка при 50000 KZT — 44080 KZT, 8 строк, 0 дефицитов; при 5000 KZT — 4720 KZT, 5 строк, 4 дефицита. На обеих fixtures отдельно перепроверены через Decimal yield, остатки/expiry, integer packs/MOQ/max, стоимость/бюджет, receiving capacity и zero-day lead time. `python .cache/bauyrdak-csv-20261013/package_bundle.py` (bundled Python) — ZIP 11 файлов, 12025 байт, CRC и byte equality 11/11 PASS, SHA256 `2d11f2368bb33a743e5f158d42290e532cb1e264700893194ce22a2517c63f35`. `python -X utf8 scripts/check_secrets.py --no-report` — 371 candidate files, 0 findings. Генератор и одноразовые проверки оставлены в ignored `.cache`, в ZIP только данные/инструкция/результаты.

**NOT TESTED:** действующая пользовательская БД и совместимость с произвольными изменёнными справочниками/активированными рецептами, ручная загрузка через браузер, UI-утверждение/аудит/экспорт этого комплекта, финальный выбор HGB, PostgreSQL, полная регрессия. Временные fixtures не открывали основную БД; работающие сервисы не останавливались и не перезапускались. Следующий шаг пользователя — импорт в SYNTHETIC/DEMO по инструкции, начиная с `branches.csv`.

## 12.10.2026 — вычитка казахского текста интерфейса (независимая проверка)

**DONE:** все 627 строк KK/RU (словарь web, тексты компонентов, названия в `data/kz`) вычитал отдельный агент Fable по извлечённому файлу, без доступа к репозиторию. 67 предложений (6 ошибок смысла/грамматики, 61 улучшение) проверены и применены, 3 скорректированы. Единые термины: «қор кесіндісі», «қалдық», «дерек көзі», «деректер режимі», «есептеу» для расчёта (не «есеп» = отчёт), «өткізу», «шығыс», «нетто», «құсбелгі»; в демо-наборе «Мәнті / Манты». Те же казахские сообщения API (13 мест в 5 файлах) и метка мобильного приложения выровнены; 11 браузерных спецификаций обновлены под новые тексты; design copy и manifest пересозданы.

**TESTED:** полная Python-регрессия 503: 502 PASS + 1 POSIX skip (297.5 с); `npm run build` PASS; складские live 1/1 + 1/1. Браузерный набор на новой fixture: 87 passed, 2 failed, 2 skipped (15.9 мин) — оба отказа — 15-секундное ожидание метрик dashboard (ответ до 15.2 с при 0.4–0.9 ГБ свободной памяти); повтор `workflow.spec.ts` на новой fixture — 5 passed, 1 failed (страница входа не отрисовалась за 180 с при ответах API ≤ 3 с); этот тест отдельно — 1/1. HTTP 5xx нет. Каждый тест прошёл хотя бы раз на этом коде, но единого чистого прогона 89/89 нет — повторить на разгруженной машине перед выпуском. [Свидетельство](../artifacts/verification/kk-copy-review-20261012.json).

**NOT TESTED:** mobile typecheck/tests после смены одной метки; вычитка человеком — носителем языка.

## 11.10.2026 — казахстанская адаптация demo: набор Кызылорды и требования запуска в РК

**DONE:** воспроизводимый SYNTHETIC-набор `data/kz` (генератор `scripts/generate_kz_demo.py`, только stdlib, seed 2025): 3 филиала Кызылорды (асхана у вокзала, кафе бизнес-центра, семейный ресторан), 12 казахских блюд, 14 ингредиентов с KK/RU названиями, цены 2025 года в тенге по уровням БНС, 5 поставщиков (один с доставкой на следующий день), официальные праздники и переносы РК 2024–2025 (`reference_rk_days_off.csv` с правовым основанием), Рамазан, климат; два просроченных лота на срезе 2026-01-01. Те же девять схем и даты. `scripts/seed_demo.py` по умолчанию загружает `kz` (`--dataset`/`DEMO_DATASET`, `raw` — исходный набор диплома); `seed()` для тестов/fixtures и `run_research.py` остаются на `data/raw`; база с уже загруженным demo сохраняет свой набор (предупреждение, без удаления). Docker-образ копирует `data/kz`; `.gitattributes` хранит байты `data/kz`; manifest получил раздел `demo_datasets`. Документы: [data/kz/README.md](../data/kz/README.md), [KAZAKHSTAN_LAUNCH_RU.md](../docs/commercial/KAZAKHSTAN_LAUNCH_RU.md) (язык, UTC+5, ст. 12 Закона № 94-V о хранении персональных данных в РК, домен `.kz`, НДС 16% с 2026, ограничение прогноза по праздникам), DEPLOYMENT_VPS §9, backlog №9–10, DECISIONS.

**TESTED:** `tests/test_kz_demo_data.py` 6/6 (9.2 с): побайтное пересоздание всех файлов, полная сетка дат без пропусков, kg/L, origin, точное совпадение флагов календаря с официальным списком, продажи = min(скрытый спрос, порции), seed → импорт всех 9 файлов → HGB-прогноз → закупка 150000 ₸ (`optimal`, 0 дефицитов, исключены просроченный лот и предложение со сроком 1 день). Связанные suites (import parser, engine, tenant CLI, security settings, package release) — 57/57. `run_research.py --data-dir data/kz`: HGB WAPE 16.94/21.43/18.94%, лучший baseline 16.99/29.18/24.73%, покрытие p10–p90 78.3/81.0/74.7% при номинальных 80%; бюджеты 75000/200000 ₸ дают ожидаемые дефициты/их отсутствие. `start.ps1` на новой SQLite загрузил `kz`; `verify_runtime.py` через web-proxy — **87/87** ([отчёт](../artifacts/verification/kz-demo-runtime-20261011.json)), HTTP 500 нет. Часовой пояс: в `tzdata 2025.3` Asia/Almaty, Qyzylorda, Qostanay, Aqtobe, Oral = +05:00 на 2026-01-01. Полная Python-регрессия: 502 случая за 248.2 с: 501 PASS + 1 POSIX skip, 0 failures/errors (новый `tests/test_check_secrets.py` — отдельно 1/1). [Свидетельство](../artifacts/verification/kz-demo-20261011.json).

**NOT TESTED:** Docker-образ с `data/kz` не пересобирался (Docker остановлен из-за памяти), seed `kz` на PostgreSQL, browser-suite на казахстанском наборе (e2e по замыслу использует `data/raw`), mobile, новый архив выпуска (v3 этого изменения не содержит). Признак праздников РК в прогнозе не реализован — ждёт решения владельца.

## 11.10.2026 — финальный архив v3 (137a17d) проверен полностью

**DONE / TESTED:** `releases/2026-10-11-final-3/AsBoljam_Final.zip` из чистого commit `137a17d`: 334 файла, 1974209 байт, SHA256 `4afdeb480d94a222e790855c93a14efc21b58f462dbe38f7ad6d74e094532bf5`; упаковщик CRC/хеши/secret scan PASS; независимо CRC, sidecar, 334/334 = manifest = дерево commit = Git-blob. Чистая установка в новую папку: venv из lockfile, `npm ci` 0 уязвимостей, миграции 0001–0008, seed; HTTP `verify_runtime.py` 87/87; полный browser-suite 89 passed + 2 skip (5.8 мин), затем складские live 1/1 и 1/1 (REAL/TEST) — итого 91/91; SQLite restore drill 14/14 (23 таблицы, 58337 операционных строк, integrity OK); `npm run build` PASS. По логам API за browser-suite: `/dashboard` p50 0.57 с, max 2.3 с; без HTTP 500. Включает диагностику неполной истории и остатков, KK/RU для всех видимых отказов, пакет развёртывания и исправление `STALE_VERSION`. Полная Python-регрессия на тех же исходниках приложения (`fcb06d2`): 495 PASS + 1 POSIX skip. [Свидетельство](../artifacts/verification/release-20261011-final-3.json).

**История попыток:** v1 `releases/2026-10-11-final` (`fc0af29`) — проверен 88/88, затем дополнен улучшениями; v2 `releases/2026-10-11-final-2` (`ae88c64`) — 87 passed, 2 failed (регрессия текста `STALE_VERSION`, исправлена в `137a17d`; HGB-задание 125.6 с при таймауте 120 с на перегруженной машине). Старые архивы сохранены.

**NOT TESTED:** production deployment на сервере (нужны решения владельца), PostgreSQL для изменений после `813dab4` (затронуты только пути ошибок без SQL-особенностей), APK текущего кода и устройство, реальный пилот. Этот commit добавляет только документы/свидетельство.

## 11.10.2026 — архив v2 (ae88c64): найдена и исправлена регрессия текста устаревшего плана

**TESTED (v2, ae88c64):** `releases/2026-10-11-final-2/AsBoljam_Final.zip` — 334 файла, SHA256 `a676d450cf8c9ad0843f04acda04d1217250cd4ddf1a254e412f69e8feda3886`, CRC/manifest/Git-blob 334/334; чистая установка: `npm ci` 0 уязвимостей, HTTP 87/87; полный browser-suite: 87 passed, **2 failed**, 2 skipped (15.7 мин, CPU 100%, ~0.3 ГБ свободной RAM); складские live 1/1 и 1/1. Падение 1 — **регрессия из `a816d1d`**: новый перевод `error_STALE_VERSION` заменил прежний текст «План обновлён. Проверьте последнюю версию.», который ожидает live-тест устаревшего утверждения; после изменения переводов я прогнал только mock-спецификации — live-проверку пропустил. Падение 2 — HGB-прогноз завершился успешно, но за 125.6 с при таймауте теста 120 с (на v1 — 10–30 с; причина — нагрузка машины).

**DONE:** `error_STALE_VERSION` возвращён к прежней формулировке. Повтор обоих тестов на настоящем API v2 с web из репозитория: 2/2 PASS (29.9 с и 19.8 с). Архив v2 содержит регрессию и не является финальным; будет новый архив.

## 11.10.2026 — понятные отказы закупки при неполном срезе остатков (REAL)

**DONE:** `INVENTORY_COVERAGE_REQUIRED` и `STALE_INVENTORY` раньше не говорили, какого ингредиента нет в срезе и на какую дату нужен срез. Теперь (правила проверки прежние) отказ содержит требуемую дату среза, даты имеющихся срезов (до 10 последних) или список ингредиентов без строки остатка с названием, единицей и блюдами, которым они нужны (до 100, плюс общее число). Страница закупки показывает это на KK/RU с подсказкой: добавить посчитанный остаток, а при реальном отсутствии — явный ноль; отсутствующая строка не считается нулём.

**TESTED:** полная Python-регрессия на `fcb06d2`: 496 тестов — 495 PASS + 1 POSIX skip, 0 failures/errors, 480.8 с. REAL API: недостающий `required-extra` назван с единицей и блюдом; новый тест `STALE_INVENTORY` — без срезов `[]`, после импорта более раннего среза `['2026-03-31']`, задание не создаётся; `test_real_api`, `test_api`, `test_ui_copy`, `test_import_lineage`, `test_stock_api` — 59/59; браузер `real_data_context` 9/9 (новый тест: оба отказа, KK→RU, без текста API, ровно 2 запроса); визуальная проверка 1440 и 390 px без горизонтальной прокрутки; web build PASS; OpenAPI без изменений; контракты UI-copy регенерированы.

## 11.10.2026 — отказы API и предупреждения на выбранном языке (KK/RU)

**DONE:** сообщения API написаны по-казахски; в web переводы были лишь у нескольких кодов, поэтому русский интерфейс для большинства отказов (импорт, даты, ключи запроса, пароль, утверждение и др.) показывал казахский текст API, а складские страницы для 34 кодов — только «операция не выполнена (КОД)». Добавлены KK/RU тексты для 77 общих кодов (`error_*` в `shared.tsx`, используются `ErrorBox`) и 34 складских (`stockCopy.ts`); таблица ошибок строк импорта и предупреждения dashboard (`INVENTORY_UNKNOWN`) берут текст по коду и выбранному языку, при отсутствии перевода остаётся прежний текст. Новый тест `tests/test_ui_copy.py` сканирует коды в исходниках API и требует для каждого видимого в web кода непустые различающиеся KK и RU тексты без казахских букв в русском; операторские/настроечные/native-коды исключены явным списком.

**TESTED:** `test_ui_copy` 2/2 (77 общих + 59 складских кодов; первый прогон выявил, что 5 складских кодов переводятся в общем словаре, — правило теста уточнено); браузер с подменой API: `real_data_context` 8/8 и `import_history` 8/8 (новые проверки KK→RU для `ORIGIN_NOT_CLOSED`, `INVENTORY_UNKNOWN`, строки импорта `INVALID_VALUE`, без исходного текста API), остальные mock-спецификации 63/63; web build PASS; контракты UI-copy регенерированы. Python-код API не менялся.

**NOT TESTED:** live-прогон браузера этих экранов на настоящем API в этом шаге; mobile использует собственные тексты.

## 11.10.2026 — понятный отказ при неполной истории продаж (REAL)

**DONE:** раньше REAL-прогноз при неполной истории отвечал общим `DATA_HISTORY_INCOMPLETE` без указания блюда и даты; ресторан со сменой меню не мог понять, что исправлять. Теперь отказ (правило допуска не изменено — решает по-прежнему `validate_forecast_history`) содержит диагностику по каждому блюду: `ready`, `too_short` (новое блюдо), `gap` (первый пропущенный день), `ended` (нет строк до выбранной даты), дни подряд до origin, период данных, название блюда. Web показывает таблицу только проблемных блюд на KK/RU с подсказкой: нулевую строку добавлять только для реально закрытого дня или дня без продаж, иначе ждать накопления истории; пропуск не превращается в ноль. Общий клиент `ApiError` сохраняет структурированные детали (`details`, необязательно, совместимо с mobile). Перевод `error_DATA_HISTORY_INCOMPLETE` добавлен: в RU-интерфейсе больше не показывается казахское сообщение API для этой ошибки. Контракты UI-copy и `data_manifest` регенерированы (`importer_sha256` отражает изменение `importing.py` из `01850dc`).

**TESTED:** `HistoryCoverageTests` 2/2 (все статусы, чужой филиал и будущие дни игнорируются, согласованность с правилом допуска); REAL API: отказ на 30.03 сообщает `too_short` 83/84 для `test-meal`; связанные suites `test_engine`, `test_real_api`, `test_real_execution`, `test_api`, `test_run_status` — 73/73; браузер `real_data_context.spec.ts` 7/7, включая новый тест KK→RU (только проблемные блюда, ID без названия, отсутствие казахского текста API в RU, без повторной отправки); web build PASS; mobile typecheck PASS, tests 13/13; OpenAPI без изменений.

**Найдено, не исправлено:** из ~90 кодов ошибок API переводы в web есть лишь для нескольких; для 403/409 есть общие формулировки, остальные отказы в RU-интерфейсе показываются на казахском. Следующий пункт backlog №5.

## 11.10.2026 — пакет развёртывания на одном сервере с HTTPS (проверен локально)

**DONE:** `infra/compose.prod.yml` (Caddy с автоматическим HTTPS для домена; API, web и PostgreSQL без опубликованных портов; ротация docker-логов 10 МБ × 5 у всех сервисов), `infra/Caddyfile` (без admin endpoint и без access log, HSTS, без `Server`), `infra/production.env.example` (только имена и заглушки), `scripts/backup_postgres.sh` (pg_dump custom, проверка `pg_restore --list`, SHA256, без перезаписи, удаление старых копий только по явному `BACKUP_RETENTION_DAYS`), `scripts/verify_tls_deployment.py`, runbook [DEPLOYMENT_VPS_RU](../docs/commercial/DEPLOYMENT_VPS_RU.md) со списком решений владельца.

**TESTED (локально, не deployment):** стек с `ASBOLJAM_ENV=production`, `localhost` и внутренним CA Caddy (`caddy:2.10.2-alpine`, digest записан): compose config валиден; API healthy после production-валидации; demo seed отклонён; `verify_tls_deployment.py` 15/15 (доверенный сертификат по корню CA, HSTS, нет `Server`, HTTP→HTTPS, readiness, `X-Request-ID`, порты 8000/3000 закрыты, чужой Origin 403, cookie Secure/HttpOnly/SameSite, вход/выход, отзыв сессии); логи без запросов Caddy, секретов и сырых URL; backup: 3 копии, `sha256sum -c` OK, неверное `BACKUP_RETENTION_DAYS` теперь отклоняется до создания копии (первая версия создавала лишнюю копию — исправлено и перепроверено), восстановление копии в новую базу с совпадающими количествами строк. [Отчёт](../artifacts/verification/deployment-config-20261011.json).

**NOT TESTED / BLOCKED:** публичный сертификат (ACME), DNS, реальный сервер, firewall, нагрузка, внешнее хранение копий, интерактивный `manage_tenant bootstrap --apply` через TTY. Для запуска нужны решения владельца (DEPLOYMENT_VPS_RU §9).

## 11.10.2026 — финальный ZIP проверен чистой установкой, браузером и восстановлением

**DONE / TESTED:** `releases/2026-10-11-final/AsBoljam_Final.zip` создан из чистого commit `fc0af29`: 323 файла, 1930862 байт, SHA256 `da5abe1b0dc6e0e5005e82b583b02302634825ee58c9e6cc4d8d36764036ee1f`. Упаковщик: CRC/хеши/secret scan PASS; независимо: CRC, sidecar SHA256, 323/323 = manifest = дерево commit, 323/323 побайтно равны Git-blob. Чистая установка в новую папку вне репозитория через `start.ps1 -Install`: venv из lockfile (anyio 4.14.2), `npm ci` — 0 уязвимостей, миграции 0001–0008, seed; `verify_runtime.py` через web-прокси 87/87. Browser: полный suite 86 PASS + 2 skip (складские live требуют отдельных баз) за 9.2 мин, затем оба складских live-сценария на новых фикстурах — 1/1 и 1/1 (REAL/TEST); итого 88/88, включая REAL/TEST workflow и три live-сценария, падавшие на RC. По JSON-логам API: `/dashboard` p50 1.5 с, max 4.3 с (на RC 7.7/22.2 с), без HTTP 500. SQLite restore drill на установке: 14/14, integrity/FK OK, 23 таблицы (58337 операционных строк) совпадают. `npm run build` PASS; mobile typecheck PASS, tests 13/13. [Свидетельство](../artifacts/verification/release-20261011-final.json).

**NOT TESTED:** production deployment (сервер, домен, TLS, нагрузка, failover), APK текущего кода и устройство, реальный пилот, POSIX SIGTERM в этом этапе. Этот commit добавляет только документы/свидетельство; архив соответствует `source_commit` из manifest.

## 11.10.2026 — PostgreSQL, Docker/Nginx и восстановление PostgreSQL на финальном коде

**DONE / TESTED:** свежие образы из `81a550b` (Python 3.13.16, anyio 4.14.2, PostgreSQL 17.11) в новом изолированном compose-проекте: `verify_runtime.py` через Nginx 87/87 PASS; после исправления производительности на PostgreSQL `/dashboard` 0.16–0.73 с, `/plans/{id}` 0.29 с. Логи Nginx/API/worker: только allowlisted поля, секретов и access-строк нет, ID прокси совпадают с API, цепочки forecast/procurement до worker прослежены. Учение по восстановлению PostgreSQL: `pg_dump` → новая база → `pg_restore --exit-on-error` → `verify_restore.py --restored-from-environment`: 13/13 проверок, совпадают количества строк ключевых таблиц, планы, CSV утверждённого плана, история расчётов, импорты, 9 CSV и audit (кроме двух записей входа самого учения — правило уточнено в `b984fa5`). PostgreSQL suites (`test_import_lineage`, `test_run_status`, `test_tenant_isolation`, `test_real_api`, `test_stock_service`, `test_request_logging`): первый прогон — 77 тестов без failures/errors/skips, но статус failed из-за учёта схем (раннер ждал схему на каждый тест, `test_request_logging` использует одну фикстуру на класс: 68 вместо 77); отчёт сохранён. Раннер исправлен (`813dab4`), повтор — PASS: 77 тестов, 68/68 фикстур, 77 тел на PostgreSQL, чистое дерево. [Сводное свидетельство](../artifacts/verification/launch-readiness-20261011.json).

**NOT TESTED:** финальный ZIP после этих коммитов, его чистая установка, полный browser-suite с REAL/складскими фикстурами и SQLite-учение по восстановлению — следующий шаг. Шаг `docker compose cp` дампа наружу не выполнялся. Production, нагрузка, mobile, пилот — без изменений.

## 11.10.2026 — anyio 4.14.2 и проверка в venv строго из lockfile

**DONE:** `requirements.lock`: `anyio` 4.11.0 → 4.14.2 (PYSEC-2026-4024/4025). Новый venv из lockfile совпадает с ним полностью (`pip freeze` = lock), `pip-audit` по lockfile: 28 пакетов, 0 уязвимостей. Тест готовности дочернего процесса больше не сравнивает `Popen.pid` с PID интерпретатора: в Windows venv `python.exe` — лаунчер, настоящий интерпретатор имеет другой PID (проверено экспериментом: 2720 ≠ 30492; в глобальном Python совпадают). Тот же эксперимент показал, что завершение лаунчера останавливает и настоящий расчёт (через 1 с процесса нет), то есть `JOB_TIMEOUT` в установке через `.venv` работает.

**TESTED:** полная регрессия в venv из lockfile: 491 тест — 489 PASS, 1 FAIL, 1 POSIX skip, 261.7 с. Единственный FAIL — `test_real_hung_child_is_terminated_and_private_files_removed`: фикстура ждала совпадения PID и через 10 с сообщала «не стартовал». После исправления проверки готовности `test_worker_process` 13/13 PASS в venv и 13/13 в глобальном Python. Mobile `npm audit` проанализирован (28; закрываются только мажорным обновлением Expo SDK/React Native, в основном инструменты сборки) — внесено в backlog, не исправлено.

**NOT TESTED:** полный повтор всей регрессии после правки теста (исправлен только тест, приложение не менялось); PostgreSQL, новый RC, browser-suite и restore-учение — следующие шаги.

## 11.10.2026 — проверка RC из ZIP: найден и исправлен медленный dashboard (IN PROGRESS, остановлено по просьбе владельца)

**DONE:** RC `releases/2026-10-11-rc/AsBoljam_Final.zip` из `347d90d`: 316 файлов, 1854657 байт, SHA256 `a7a451d894adf47882a8a000377a2d89ee25b0a451ecd5496728c55c934b4716`; упаковщик CRC/хеши PASS; независимо: CRC, sidecar SHA256, 316/316 файлов = manifest = blob'ы commit. Чистая установка в новую папку вне репозитория (`C:\Users\ASUS\AsBoljam-install-check\rc-20261011-347d90d`) через `start.ps1 -Install`: новый venv, pip из lockfile, `npm ci`, миграции 0001–0008, seed; API ready, web 200, worker работает. `verify_runtime.py` через web-прокси установленной копии: 87/87 PASS. `npm run build` установленной копии PASS.

**Найдено browser-suite установленной копии:** 80 passed, 6 failed, 2 skipped (16.0 мин). Разбор: `real_data_live` — не подготовлена фикстура `prepare_real_e2e.py` (предусловие, не дефект); `sessions_imports` analyst — строгий `getByRole('status')` ловит одновременно инфо-блок и индикатор загрузки `RecentRuns` (детерминированно, dev и production build); `tenant_onboarding:72` — в dev StrictMode стартовое чтение `/session/me` выполняется дважды (на production build тест проходит); три live `workflow.spec` — страницы не успевали за 15 с: JSON-логи API показали `/dashboard` медиана 7.7 с, максимум 22 с, `/forecasts` до 24 с, `/plans/{id}` p95 8 с. Профилирование: каждая проверка свежести заново читала ORM-объекты и канонически хешировала ~9–18 тыс. строк, dashboard делал это до 6 раз за запрос.

**DONE (исправление):** freshness lineage читает колонки вместо ORM, кэширует канонический хеш по сохранённому JSON-тексту (контент-адресно, изменение строки даёт новый текст) и делит состояние по селекторам в пределах одного запроса; dashboard использует общий кэш для планов и прогноза; `rows_for`/`workspace_context` читают только колонку `data`. Сравнение полей свежести (row_sha256, revision, batch_id, record_id, branch_id) и правила отбора не менялись. На копии БД установленной версии: dashboard 8.5 → 1.4 с (медиана), план 3.1 → 0.7 с, список прогнозов 3.9 → 0.5 с (CPU машины 90–100%, значения ориентировочные). 63/63 ответа (2 организации, все филиалы, планы, прогнозы, CSV) побайтно равны прежнему коду. E2E: локаторы `role=status` сужены до проверяемого сообщения; счётчик чтений сессии считается от стартовой базы. Lockfile: `source-map-js` 1.2.1 → 1.2.2 (GHSA-68fv-2mgg-jv7q, dev/build-only). Добавлены `scripts/verify_restore.py` (учение по восстановлению: SQLite или восстановленная оператором БД) и [INSTALL_UPDATE_BACKUP_RU](../docs/commercial/INSTALL_UPDATE_BACKUP_RU.md).

**TESTED:** `test_import_lineage` 12/12 PASS (2 теста адаптированы к контент-адресному кэшу с сохранением смысла, 1 новый тест dashboard); `sessions_imports` + `tenant_onboarding` 16/16 PASS на dev-сервере установленной копии; `npm audit` 0 после обновления lockfile.

**TESTED после commit `01850dc`:** полная Python-регрессия на тех же исходниках приложения завершилась: 491 тест — 490 PASS + 1 POSIX SIGTERM skip, 0 failures/errors, 400.2 с (на момент первого commit было выполнено 313/491).

**NOT TESTED / IN PROGRESS:** не проверены: PostgreSQL для `CAST(data AS TEXT)`/колонок; `verify_restore.py` не запускался; новый RC с исправлением, повторная установка и полный browser-suite не выполнены; `npm ci`/build с `source-map-js` 1.2.2. Не исправлено: `anyio` 4.11.0 (PYSEC-2026-4024/4025, исправление 4.14.2) в `requirements.lock`; mobile lockfile — 28 уязвимостей npm audit (1 critical `shell-quote`, в основном Metro/Jest/Expo CLI), требует обновления Expo SDK. Установленная RC-копия и её БД остаются вне Git.

**Следующие шаги:** полная регрессия; PostgreSQL suites (`test_import_lineage`, `test_real_api`, `test_stock_service`, `test_request_logging`) через `verify_postgres_security.py --report-name postgres-lineage-observability-20261011.json`; `anyio` 4.14.2 + регрессия; новый RC ZIP → установка → browser-suite (с `prepare_real_e2e.py`) → `verify_runtime.py` → `verify_restore.py`; финальный ZIP и документы.

## 11.10.2026 — диагностика request → job завершена

**DONE:** server-generated `X-Request-ID` (32 hex) на каждом ответе, включая ранние 400/413, preflight и middleware 500; входящий и выставленный маршрутом ID игнорируются. JSON `http.request` содержит только method, шаблон маршрута или `unmatched`, status, duration и фиксированный `code` (`HTTP_REQUEST_FAILED` / `HTTP_REQUEST_CANCELLED`). `job.queued` пишется только после commit с request_id; worker пишет `job.claimed`, `job.finished`, `job.discarded` (CAS loser/missing), `job.released`, `job.lease_expired`, `job.publication_error` только по фактическому исходу транзакции. Необработанное исключение до заголовков даёт один безопасный 500 с security headers и CORS для разрешённого origin; после заголовков второй ответ не отправляется. Серверу передаётся только `RuntimeError: HTTP_REQUEST_FAILED` без исходной цепочки. Порядок middleware: correlation → CORS → protection. `--no-access-log` в start.ps1/start.sh/cloud_verify.sh/Dockerfile.api, Nginx пишет JSON `proxy.request` (status, время, X-Request-ID API). Runbook: [WORKER_OPERATIONS_RU](../docs/commercial/WORKER_OPERATIONS_RU.md). Приоритетный [backlog запуска](../docs/commercial/LAUNCH_BACKLOG_RU.md) составлен.

**TESTED:** первый focused прогон 36 тестов — 35 PASS, 1 FAIL из-за ошибки в самом тесте (строка `inner-` входит в шаблон `/test/inner-header`); исправлена только проверка теста, повтор `test_request_logging` 10/10 PASS. Полная Python-регрессия 490 тестов: 489 PASS + 1 POSIX SIGTERM skip, 0 failures/errors, 346.5 s. Настоящий uvicorn с `--no-access-log`: 10/10 проверок; контроль без флага подтвердил запись сырого query в access log Uvicorn. Свежие Docker-образы из текущего дерева + PostgreSQL 17.11 + Nginx 1.30.5: `verify_runtime.py` через Nginx 87/87 PASS (login → роли/CSRF → forecast → procurement → approval → audit → export → CSV import/replay); логи Nginx/API/worker без паролей, маркеров, сырых путей и access-строк; цепочка request → job → worker прослежена. OpenAPI идентичен контракту. [Отчёт](../artifacts/verification/request-logging-20261011.json).

**NOT TESTED:** focused-тесты диагностики на PostgreSQL (код проверен на PostgreSQL через Docker HTTP workflow), POSIX SIGTERM, error log Nginx при отказе upstream, доставка/ротация/хранение логов, production TLS/нагрузка. Web/mobile/research не менялись и не перезапускались. **Следующий пункт:** backlog №2 — чистая установка из нового ZIP и проверенный backup/restore.

## 11.10.2026 — подробный README для продолжения в Claude Code

**DONE:** README расширен до 18 разделов: продукт/сценарий фастфуда, точные девять CSV, реальные признаки и обучение моделей, закупка/Decimal/yield, склад/рецепты/count anchors, роли/изоляция, архитектура/миграции0001–0008, запуск, фактические проверки, ZIP/APK, незавершённая диагностика и готовый стартовый промпт. Исторические устаревшие TODO отмечены явно. Код приложения и локальный незавершённый diff не изменялись этим обновлением документации.

**TESTED документация:** read-only сверка с кодом и JSON evidence; Python AST/path check без импорта API: 73 Markdown-ссылки,19 явных anchors,9 CSV-схем совпадают с SCHEMAS, fences сбалансированы. Проверка staged diff и secret scan перед commit. **NOT TESTED:** приложение заново не запускалось, тяжёлые suites/build/research/native не повторялись ради README. Запуск новых worker logging tests был начат в предыдущем сеансе, но его итог недоступен — PASS не подтверждён; API logging suite пока отсутствует.

**IN PROGRESS:** локальная интеграция request→job в API/worker/infra остаётся незакоммиченной; базовый emitter c9b288a уже проверен и отправлен. Следующему исполнителю: сначала git status/diff и README§15.1, затем завершение согласованного scope и его проверки. **BLOCKED внешними данными:** реальный бизнес-пилот и измеренная экономия требуют согласованного предприятия.

## 10.10.2026 — безопасный JSON-вывод диагностики

**DONE:** отдельный allowlisted emitter: только известные события/поля, допустимые server IDs/коды, конечные числа; неизвестные поля не сериализуются. Ошибка вывода не меняет результат транзакции. **TESTED:** `python -X utf8 -m unittest discover -s tests -p test_observability.py -v` —5/5 PASS,0.022s; секретные sentinels,100 конкурентных строк, закрытый/неисправный stream. [Отчёт](../artifacts/verification/observability-emitter-20261010.json). **IN PROGRESS / NOT TESTED:** интеграция HTTP/requestID и worker lifecycle, production logging/retention.

## 10.10.2026 — проверенный исходный архив пересчётов

**DONE / TESTED:** `releases/2026-10-10-count-anchor/AsBoljam_Final.zip` создан из чистого commit `a3d5038fde409a913dd48d45f2dc4570fb19d1e7`: 303 исходных файла, 1791761 байт. CRC, состав архива, размеры и SHA256 каждого файла проверены упаковщиком и независимым повторным чтением. SHA256 ZIP: `45da77922c55e19a66048e8dc4c9b112e7ea7ffa59028891c3c62b3bc5066e01`. [Свидетельство упаковки](../artifacts/verification/release-20261010-count-anchor.json). Следующий commit фиксирует только документацию и результат упаковки; код приложения совпадает с source_commit архива. Старые ZIP и приватные backup сохранены. **NOT TESTED:** новая установка из распакованного ZIP, production, реальный пилот и новый APK/device.

## 10.10.2026 — web пересчётов и сквозная приёмка

**DONE:** KK/RU интерфейс принятия полного нового остатка, разницы по партиям, обязательное подтверждение, история, точный повтор при потерянном ответе, права/филиал/источник и защита от устаревших ответов. Основа чтения и плана видна по дате. Отмена движений прежнего периода недоступна; дата нового движения начинается с действующей основы. README, контракты UI/OpenAPI, runbook и release gates обновлены.

**TESTED:** финальные29/29 Chrome API-fixture проверок (76.553513s), TypeScript/Vite PASS (4.17s),390px RU screenshot просмотрен. Live1/1 PASS с первой попытки (48.000971s suite) на новой generated REAL/TEST SQLite: login → открытие → старый approved plan → HTTP CSV correction → блокировка → два UI-пересчёта и прихода → старый день → сверка → настоящие forecast/procurement worker → UI approval → audit/export. Журналversion5/movementsequence2, два anchor-audit, старый approved CSV побайтно прежний,0 pageerrors. Исходники стабильны. [Отчёт](../artifacts/verification/stock-count-anchor-web-20261010.json).

После полного Python изменён только standalone browser-fixture helper:85 REAL/TEST дней для двух последовательных origin, SYNTHETIC84 и фиксированный cutoff сохранены. Код приложения не менялся. Созданные API8012/worker/web3013 остановлены, данные и старые backups сохранены. **IN PROGRESS:** общая коммерческая подготовка; следующий локальный участок — безопасная связь request→job в логах. **NOT TESTED:** production/load/TLS, бизнес-пилот, свежий APK/device. **BLOCKED внешними данными:** измеренный эффект/POS требуют реального согласованного источника.

## 10.10.2026 — общая регрессия после пересчётов

**TESTED:** `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` —454 случая за512.179s:453 PASS,0 failures/errors,1 POSIX-only SIGTERM skip на Windows. Все API/worker/test/script исходники неизменны в течение прогона, временный global API import направлен в `.cache/count-anchor-full-regression-import.sqlite`. [Отчёт](../artifacts/verification/count-anchor-regression-20261010.json). Это новый фактический полный прогон; прежние неуспешные отчёты сохранены как история.

**IN PROGRESS:** новая live browser приёмка на отдельном generated REAL/TEST fixture; она не подтверждает бизнес-пилот. **NOT TESTED:** production/load/device; научные расчётные алгоритмы не менялись, research без причины не повторялся.

## 10.10.2026 — API подтверждённого пересчёта и PostgreSQL

**DONE:** preview → явное подтверждение полного пересчёта → неизменяемый документ/аудит/receipt. Раздельные sequence движений и version журнала, чтение по датам, запрет обратной записи через принятый срез, строгая полнота партий и неизменность источника. Закупка сохраняет выбранный срез своего периода; поздние пересчёты не устаревают прежний план, утверждённая выгрузка сохраняется.

**TESTED:** SQLite anchor16/16 (5.911s), arithmetic16/16 (0.518s), service20/20 (2.484s), HTTP6/6 (15.955s). Первоначальный service19/20 FAIL из-за ожидания целого объекта после добавления source_freshness сохранён; уточнены проверки неизменных rows/date/anchor и изменившейся свежести. [Focused отчёт](../artifacts/verification/count-anchor-service-20261010.json). PostgreSQL80/80 PASS (122.146s):79 реальных PG bodies и1 pure engine, стабильные исходники, без skips/errors/failures. [PG отчёт](../artifacts/verification/postgres-count-anchor-20261010.json).

**DONE / TESTED:** основная SQLite0007→0008 после verified backup `backups/pre-count-anchor-0008-20261010T083943699092Z.sqlite`. Хеши и количество строк всех21 старых таблиц совпали, новая таблица пуста, integrity/FK PASS. [Отчёт миграции](../artifacts/verification/count-anchor-main-migration-20261010.json). Контейнер PostgreSQL остановлен, прежние БД/volumes сохранены.

**IN PROGRESS:** финальная Python-регрессия и новая live browser приёмка. **NOT TESTED:** production/реальный пилот/device. Численные forecast/procurement алгоритмы не менялись; успешный research без причины не повторялся.

## 10.10.2026 — хранилище подтверждённых пересчётов

**DONE:** migration0008 добавляет пустую таблицу stock_count_anchors с зафиксированными строками, происхождением, расхождениями, причиной и границей прежних движений. Исходный baseline и движения не переписываются. Ограничения базы связывают версию журнала с отдельными последовательностями пересчётов и движений; tenant/orphan guards учитывают новую историю.

**TESTED:** новые миграционные тесты7/7 PASS (0.748s); затронутые ожидания схемы и guards10/10 PASS (0.974s), изолированная SQLite. Команды и ограничения: [отчёт](../artifacts/verification/count-anchor-migration-20261010.json). **IN PROGRESS:** service/API/UI и PostgreSQL. **NOT TESTED:** основная база0007 ещё не обновлена; полный workflow, production и пилот этим коммитом не подтверждены.

## 10.10.2026 — архив складского этапа

**DONE / TESTED:** `releases/2026-10-10-stock/AsBoljam_Final.zip`, source commit `3c642defa09638aa844ef316b8fe22493bc542c9`,290 файлов,1730125 байт; CRC и хеши всех файлов PASS. SHA256 ZIP `25f83dda0acfbf2dab900b06fc5fa00bc764a0810e4c0816952dfbf91a5ab66f`. [Отчёт](../artifacts/verification/release-20261010-stock.json). Архив создан из чистого Git без баз/секретов/dependencies; старые выпуски сохранены. **NOT TESTED:** новая установка из распакованного архива, новый APK, enterprise/production. Следующий commit фиксирует только свидетельство упаковки и документацию.

## 10.10.2026 — складской интерфейс и настоящая браузерная приёмка

**DONE:** web KK/RU открывает журнал и проводит складские документы через явный preview/подтверждение; активирует полные датированные рецепты, показывает историю/обратную запись/сверку и основания плана. При смене даты прежние остатки убираются; устаревший ответ игнорируется. Совпавшие числа при изменённом исходном срезе не получают зелёный статус. Ошибки сверки и активного рецепта объясняют следующий шаг на KK/RU. Генератор manifest/design-copy/screens/tokens обновлён.

**TESTED:** финальный web TypeScript/Vite build PASS (Vite4.00s); Chrome23/23 с API-fixtures (41.2s):17 новых stock и6 REAL-context. Отдельный live1/1 (37.8s тест,40.3s suite) на свежей SYNTHETIC SQLite с настоящими API/worker: login → opening → recipe → receipt → recipe usage → reversal → reconciliation → forecast/procurement → approval → audit/export. Ширина390px и точные decimal strings проверены. [Отчёт](../artifacts/verification/stock-web-20261010.json). Предыдущие harness failures сохранены в отчёте отдельно; полный backend/research без новых изменений не повторялся.

**DONE cleanup:** остановлены только созданные проверочные процессы, основная БД и искусственные fixtures сохранены; PostgreSQL возвращён в исходное остановленное состояние без удаления volumes. [Инструкция повторения](../docs/commercial/STOCK_BROWSER_TEST_RU.md).

**TODO / NOT TESTED:** неизменяемое разрешение исправленного baseline, реальный пилот/POS, production/load/TLS и новый APK. Коммерческая готовность целиком не заявлена.

## 10.10.2026 — PostgreSQL для складского HTTP и рецептур

**TESTED:** последовательный повтор31/31 PASS (54.965s): API13/13 (36.206s), рецептуры18/18 (7.472s), включая защиту исходной организации.30 PG test bodies и1 чистый engine test; исходники стабильны. [Повторный отчёт](../artifacts/verification/postgres-stock-api-20261010-retry.json).

Первый параллельный запуск истёк по общему лимиту300s без итогов тестов; он сохранён как FAIL, а не заменён успешным результатом. [Исходный timeout](../artifacts/verification/postgres-stock-api-20261010.json). Проверочный runner получил явную ограниченную настройку30–900s, по умолчанию300; повтор использовал600s и завершился раньше55s. Production timeouts не менялись. Тестовые БД/volumes сохранены; production не проверен.

## 10.10.2026 — общая регрессия и исправление гонки в тесте worker

**TESTED:** общий Python-прогон425 случаев (470.640s), неизменные исходники:423 PASS,1 FAIL,1 POSIX SKIP на Windows. Единственный FAIL — тест зависшего child требовал маркер вычисления за0.5s, включая запуск интерпретатора. Рабочий supervisor корректно завершил ещё не стартовавший расчёт по deadline. [Исходный отчёт](../artifacts/verification/stock-regression-20261010.json).

**DONE / TESTED:** только тестовая fixture ждёт готовности реального child/PID с отдельной границей10s; затем проверяет прежний timeout0.5s, отсутствие преждевременной остановки, завершение процесса и удаление файлов. Production-код не менялся. Повтор всего связанного worker-process suite13/13 PASS (22.419s), стабильные исходники. [Повтор](../artifacts/verification/stock-worker-regression-20261010.json). Общий425-прогон не объявляется полностью зелёным задним числом и без причины не повторяется.

## 10.10.2026 — HTTP склад, актуальность закупки и сохранённые основания

**DONE:** web-session API для складских команд и активаций; закупка использует точный посчитанный срез и требует его сверки с открытым журналом. Эффективные рецепты выбираются полностью на дату, каждый yield применяется один раз. Относящиеся к периоду новые данные делают план устаревшим, будущие движения/версии не меняют старую целевую дату. Результат и CSV сохраняют основания, версии и отпечатки. OpenAPI обновлён.

**TESTED:** новые API/engine13/13 SQLite PASS (36.145s), включая реальные транзакции, конфликт версий, scope/CSRF/native denial, queue/worker, устаревшее утверждение, неизменные утверждённые CSV и повтор решения после реальной CSV-коррекции. Повтор research:9 прогнозов/36 закупок (11.759934s); все пять численных CSV совпали с сохранёнными, исключая elapsed_seconds. [Research evidence](../artifacts/verification/stock-research-20261010.json). Основная SQLite0006→0007: проверенная резервная копия, все19 прежних таблиц неизменны, новые таблицы пусты, integrity/FK PASS. [Migration evidence](../artifacts/verification/recipe-migration-20261010.json).

**IN PROGRESS:** общая регрессия, PostgreSQL для HTTP и browser-приёмка; их результаты будут записаны после завершения. **TODO / NOT TESTED:** восстановление после исправленного исходного среза, реальный пилот, production, новая native-сборка.

## 10.10.2026 — проводки склада и датированные рецептуры

**DONE:** транзакционные сервисы открытия журнала, прихода, списания, корректировки, рецептурного расхода и обратной записи; полные неизменяемые версии рецептов по филиалу/блюду/дате. Migration0007 добавляет recipe_activations и recipe_command_receipts. Preview/fingerprint/version/idempotency, повторная проверка прав, источник документа и аудит защищают каждое проведение. Исправление исходного среза блокирует новые проводки, сохраняя историю. Закрыта регистрация организации/REAL-источника поверх осиротевших новых таблиц.

**TESTED:** SQLite: stock service20/20 (10.102s), stock math16/16 (1.378s), recipe activation17/17 (6.334s), migration45/45 (10.204s), REAL source11/11 (4.631s), tenant CLI15/15 (3.007s). PostgreSQL93/93 (60.922s):91 PG test bodies и2 SQLite backup bodies, стабильные исходники. См. [отчёт](../artifacts/verification/postgres-stock-service-20261010.json).

После review добавлена проверка исходной организации при обновлении ORM-пользователя: recipe suite18/18 SQLite PASS (1.661s); эта дополнительная проверка ещё ожидает PostgreSQL-прогона.

**IN PROGRESS:** HTTP/API, procurement, web и live-приёмка интегрируются отдельно; этот commit сам по себе их не подтверждает. **TODO:** явное разрешение исправленного начального среза отдельным неизменяемым документом. **NOT TESTED:** основная БД ещё не обновлена до0007, production/pilot/device.

## 10.10.2026 — язык ошибок расчёта

**DONE:** пять известных JOB-ошибок показываются на выбранном KK/RU, включая тайм-аут. Раньше русский интерфейс показывал казахское сообщение worker. Неизвестные ошибки сохраняют прежний fallback; повторный расчёт автоматически не создаётся.

**TESTED:** контракты UI-copy обновлены; web build PASS; Chrome11/11 PASS (50.4s) с API-fixtures, включая два языка тайм-аута, отсутствие повторного POST, историю/повтор polling и ширину390px. Скриншоты обоих языков просмотрены. [Отчёт](../artifacts/verification/job-error-localization.json). **NOT TESTED:** новый live browser/backend/device прогон; сервер не менялся, его успешные проверки без причины не повторялись. Прежний ZIP остаётся снимком своего manifest commit.

## 10.10.2026 — проверенный архив текущих исходников

**DONE / TESTED:** `releases/2026-10-10/AsBoljam_Final.zip` создан из чистого commit `1e49912fe2985eb518971fdd24251766eb21a7d4`:264 файла,1612448 байт. CRC и SHA256 каждого файла проверены упаковщиком и повторным чтением; секретов по правилам сканера не обнаружено. SHA256 ZIP: `bc2ee5e7097bac7fed857aa274d9567133a9ca7f9907a57be4d931ed2036546a`. Старые архивы сохранены. [Отчёт](../artifacts/verification/release-20261010.json).

**NOT TESTED:** новая установка из распакованного ZIP, production и свежая native-сборка. ZIP содержит исходники и известные ограничения, а не подтверждение коммерческого запуска. Следующий commit фиксирует только свидетельство упаковки; точный source commit указан в RELEASE_MANIFEST.json внутри ZIP. Пилот, полный складской workflow и эксплуатационная приёмка остаются незавершёнными.

## 10.10.2026 — HTTP-приёмка worker с дочерним расчётом

**TESTED:** commit02c6cd1 —87/87 HTTP checks PASS на отдельной новой SYNTHETIC SQLite: вход, readiness, scope/role/CSRF, реальный forecast и procurement через отдельный worker, утверждение с версией/причиной/idempotency, audit/export и CSV preview/commit/replay. API запущен на127.0.0.1:8011, расчёт использовал новый subprocess worker. [HTTP-отчёт](../artifacts/verification/runtime-worker-process.json), [контекст запуска и ограничения](../artifacts/verification/worker-process-isolation.json).

Только созданные для проверки процессы API/worker остановлены, искусственная база сохранена в ignored .cache; основная база не изменялась этим прогоном. Новый browser/device/production-пилот не проверялся. Это подтверждает серверный workflow, а не готовность коммерческого запуска.

## 10.10.2026 — отдельный процесс расчёта и ограничение времени

**DONE:** worker выполняет расчёт в дочернем процессе без переменных паролей/БД. Настраиваемый срок1–3600s (по умолчанию900s), остановка при утрате захвата/доступа, heartbeat и проверка права публикации сохранены. Приватные JSON-файлы с атомарным результатом не блокируют заполненную pipe. Запрос наблюдения не перечитывает весь snapshot. Первый сигнал завершает текущую работу; manual cancel API/UI не добавлены.

**TESTED:** Windows worker47 PASS+1 POSIX skip (16.980s). Общая Python-регрессия371 случай:370 PASS+1 POSIX skip (172.918s), исходники в ходе прогона не менялись. Linux/PostgreSQL: первоначально81/82 PASS; единственный сбой вызван путём тестового помощника относительно /tmp. Исправлены только два пути POSIX-теста; повтор связанных6/6 PASS, включая настоящий SIGTERM и публикацию после завершения child. Прежние успешные suites не повторялись. Проверены настоящий forecast/REAL procurement, timeout, отзыв доступа, смена захвата, гибель родителя, очистка файлов, большой ответ и следующая задача. Compose config PASS с временным паролем только для проверки синтаксиса; сервисы не развёртывались. [Подробные результаты и исходные отчёты](../artifacts/verification/worker-process-isolation.json).

**NOT TESTED / TODO:** production deployment/load/failover и пилот. Тайм-аут не ограничивает ожидание БД при публикации; OS hard-kill может оставить приватные temp-файлы. Поток наблюдения за родителем зависит от планировщика Python при долгом удержании GIL native-кодом. Browser/build/research/native без изменений повторно не запускались; новый APK/ZIP не создан. Полный складской API/UI, датированные рецепты, procurement lineage и коммерческая приёмка остаются в плане.

## 10.10.2026 — хранилище складского журнала

**DONE (хранилище):** migration0006 добавляет пустые stock_ledgers, stock_movements и stock_command_receipts. Ограничения защищают версию, порядок, номер исходного документа и повтор обратной записи. Старые снимки не превращаются в вымышленные движения.

**TESTED:** migration suites45/45 SQLite (8.208s),45/45 PostgreSQL (17.086s;43 PG bodies и2 SQLite backup tests). Проверены сохранение старых строк, rollback, повтор и конкуренция миграции, ограничения новых таблиц. Основная SQLite обновлена с0005 до0006 после проверенной резервной копии; SHA256 содержимого всех16 прежних таблиц совпали, integrity/FK PASS, новые таблицы пусты. См. [отчёт миграции](../artifacts/verification/stock-migration.json) и [PostgreSQL](../artifacts/verification/postgres-stock-journal.json).

**IN PROGRESS / NOT TESTED:** API/UI складских документов, датированные рецепты, сверка и связь с procurement ещё не реализованы. Миграция не доказывает готовность полного склада или production deployment.

## 10.10.2026 — арифметика складских движений

**DONE (расчётный модуль):** явные партии, receipt/waste/adjustment/recipe_usage/reversal, gross decimal quantities, запрет отрицательного остатка и смены kg/L/expiry; неизвестная партия не выдаётся за ноль. Opening-сверка использует движения D..E−1 и сохраняет missing/mismatch. Рецептурный yield применяется один раз, дроби суммируются точно и округляются вверх до1e−9 только после агрегации.

**TESTED:** `python -X utf8 -m unittest discover -s tests -p test_stock_math.py -v` —15/15 PASS (2.697s). Review выявил несовместимость меток recipe_version с точками/пробелами; исправлено с проверкой реально принимаемого CSV. Первый прогон обнаружил Decimal Overflow при1E1000000; исправлена проверка через copy_abs, повтор прошёл. Проверены границы дат/сроков, рецептура, откат набора при плохой строке и различие нуля/неизвестного. [Отчёт](../artifacts/verification/stock-math.json).

**IN PROGRESS / NOT TESTED:** это основа, не готовый складской продукт. API/UI/posting, датированная активация рецепта, интеграция procurement/lineage и live приёмка ещё не выполнены. Полные критерии сохранены в [плане складского контура](../docs/commercial/STOCK_LEDGER_DESIGN_RU.md); цель выхода на рынок не завершена.

## 04.10.2026 — история и повторное открытие расчётов

**DONE:** история прогноза/закупки берётся с сервера, с фильтром выбранного филиала и типа, стабильным порядком created_at/id и страницами по20. После reload можно открыть выполняющуюся или сохранённую задачу без нового POST. Ошибка загрузки не маскируется пустой историей; есть повтор GET. `/runs` сохраняет role/org/branch isolation, лимит максимум50, no-store и безопасную проекцию без snapshot/payload.

**TESTED:** новые API7/7 SQLite (3.315s) и7/7 PostgreSQL; прежние API19/19 (20.683s), включая настоящий worker/forecast/procurement/export. Chrome9/9 (30.7s) с API-fixtures: reload для обоих типов, готовый результат, пагинация, ошибка истории и прежний polling. Web build PASS; screenshot desktop1440/mobile390 просмотрены, overflow отсутствует. До этого блока полный Python330 PASS+1 POSIX skip; после добавления истории повторены релевантные API/browser suites, а не весь неизменённый engine. [Отчёт](../artifacts/verification/job-history.json).

**NOT TESTED:** новая live browser приёмка истории, production data/load/deployment, новый APK/ZIP. Stock ledger, CPU deadline/cancellation и бизнес-пилот остаются незавершёнными.

## 04.10.2026 — понятный статус расчёта и восстановление связи

**DONE:** web показывает очередь/выполнение/ошибку на KK/RU, возраст последнего heartbeat по серверным часам и предупреждение после90 секунд без ответа. Это не процент готовности и не доказательство прогресса CPU. Ошибка получения статуса позволяет повторить GET той же задачи без нового POST; failed прекращает polling и возвращает к параметрам только по кнопке. API сохраняет роль/org/branch scope, не раскрывает snapshot/payload и отдаёт no-store; OpenAPI/shared Run обновлены.

**TESTED:** SQLite4/4 и PostgreSQL4/4 для API статуса; Chrome5/5 для queue/heartbeat/KK/RU/offline retry/failed/missing result ID, без повторного POST. Desktop1440 и mobile390 проверены визуально и на отсутствие горизонтального overflow. Web build и mobile typecheck PASS. Финальная Python-регрессия331 случаев:330 PASS,1 POSIX skip,64.760s; реальный SIGTERM отдельно проверен в Linux ранее. [Отчёт](../artifacts/verification/job-status.json).

**NOT TESTED / TODO:** браузерные новые сценарии используют детерминированные API-fixtures; новая единая live browser приёмка не запускалась. Сохранение выбора задачи после reload ещё не реализовано. Новый APK/ZIP не собраны; бизнес-пилот и deployment не подтверждены.

## 04.10.2026 — корректная остановка worker

**DONE:** первый SIGINT/SIGTERM останавливает получение новых задач, текущая завершается с heartbeat и публикацией. Захват на границе остановки возвращается в очередь с проверкой прежнего started_at; отменённые/новые захваты не затрагиваются. Ожидание SQLite claim-lock прерывается без нового вычисления; исходные signal handlers восстанавливаются, engine освобождается. Compose даёт120s на остановку.

**TESTED:** Windows worker suite35 случаев:34 PASS,1 POSIX skip. Linux/PostgreSQL25/25 PASS, включая настоящий SIGTERM дочернему процессу во время вычисления: результат сохранён, heartbeat работал, следующая задача осталась queued. Первый PG-отчёт оказался непарсируемым из-за stdout теста; runner теперь сохраняет stdout/stderr в результат suite, повтор25/25 прошёл. [Отчёт](../artifacts/verification/worker-shutdown.json).

**NOT TESTED:** фактический Compose stop/redeploy, production failover/load. Второй сигнал/Windows force stop/SIGKILL могут оставить аренду для последующего восстановления; CPU cancellation и deadline не реализованы.

## 04.10.2026 — готовность БД и актуальная HTTP-приёмка

**DONE:** `/api/v1/health` сообщает только liveness, новый `/api/v1/ready` проверяет доступ к БД и точный набор миграций. При несовместимости/недоступности —503 с безопасным кодом, без строк подключения или tenant metadata; ответы no-store, проба не чинит схему. Compose healthcheck и ожидание cloud_verify используют ready. OpenAPI обновлён. HTTP-verifier теперь проверяет идемпотентный повтор commit, неизменённую повторную строку и отдельный запрет дублей внутри CSV; tenant SYNTHETIC подтверждается после login.

**TESTED:** readiness SQLite5/5 PASS; PostgreSQL5/5 PASS; API19/19 PASS, включая OpenAPI. Настоящие HTTP API+отдельный heartbeat worker на искусственной организации —87 checks PASS: login, scope/roles/CSRF, forecast, закупка, версия/причина/idempotency утверждения, аудит, CSV и атомарный повтор импорта. [Отчёт](../artifacts/verification/readiness.json), [HTTP](../artifacts/verification/runtime-current.json).

**NOT TESTED:** новый Docker/Cloud deployment, HTTPS/нагрузка, native/бизнес-эффект. Readiness не доказывает наличие worker или прогресс модели. Неизменённый web не пересобирался.

## 04.10.2026 — heartbeat длительных расчётов

**DONE:** migration0005 добавляет nullable jobs.heartbeat_at, сохраняя исходный started_at как идентификатор захвата. Worker продлевает текущую running-задачу каждые30 секунд отдельной короткой транзакцией; повторный захват использует heartbeat или старый started_at. Старый/отменённый обработчик не может продлить новый захват или опубликовать результат. Ошибки heartbeat обезличены. [Правила обновления и ограничения](../docs/commercial/WORKER_OPERATIONS_RU.md).

**TESTED:** focused worker29/29 PASS, полный Python316/316 PASS (66.805s), PostgreSQL runner102/102 PASS (87 PG bodies,13 pure engine,2 SQLite backup;89 PG fixture schemas). Проверены фоновые heartbeat, конкуренция с reclaimer, утрата аренды, отказ старой публикации, rollback/concurrent migration и прежняя изоляция. Основная SQLite обновлена0005 после backup SHA256 e4f173286774e9e7e3428c3ee9b5ce5d0bbf01c88dceb0674c8a277034261701: прежние counts совпали, старые job columns совпали, выдуманных heartbeat0, integrity/FK PASS. [Отчёт](../artifacts/verification/worker-heartbeat.json).

**NOT TESTED / TODO:** production kill/failover/load, ожидание30 минут реального времени, graceful drain/CPU cancellation и наблюдаемость. Expiry проверяется управляемыми часами. Web/API контракты не менялись, успешные browser/build/mobile без причины не повторялись. APK/ZIP не обновлены. Общая коммерческая цель не завершена: stock ledger, эксплуатация и бизнес-пилот остаются.

## Возобновление 04.10.2026 — проверки checkpoint закрыты

**TESTED:** сохранённый commit `569ae904ace910c1164cd376310ee7bb947e1573`: Python304/304 PASS (139.282s); ранее упавший live correction/recompute/approval/export —1/1 PASS (43.7s) на настоящих API/worker и отдельной SYNTHETIC-базе. PostgreSQL worker/REAL execution/API —42/42 PASS:29 PG bodies и13 pure engine tests;29 PG fixture schemas. Исходники во время проверки не менялись. [Команды и границы](../artifacts/verification/resume-2026-10-04.json). Непроверенные в checkpoint последние worker/engine/API исправления теперь покрыты этими прогонами; единый новый прогон всех browser-сценариев не запускался.

**IN PROGRESS:** улучшение надёжности длительных фоновых расчётов. **NOT TESTED:** реальный бизнес/эффект, production deployment, свежий APK/ZIP. Неизменённые build/mock/mobile и независимые старые PG suites без причины не повторялись. Ниже сохранена история остановки; её pending-пункты читать с учётом этого обновления.

## Актуальное продолжение — источник REAL, даты и устойчивость worker, 29.09.2026

**STOP / SAVED CHECKPOINT:** пользователь попросил «стоп остановись с сохранениями». Новые проверки и разработка остановлены. API/worker/web preview и тестовый PostgreSQL остановлены, данные и volumes сохранены. Итоговая общая регрессия после последних исправлений не запускалась. При продолжении сначала повторить упавший `import_lineage_live.spec.ts` на уже подготовленной свежей small fixture в `.cache/real-live.sqlite`, затем соответствующие Python/PG проверки worker/engine/API; не считать предыдущие зелёные прогоны проверкой последних изменений.

Продолжена существующая `main` от `6d60ac491b893f0148ee072e2c765d83adb78991`. Предприятие не подключалось. Новый сгенерированный набор использует REAL-контракт только с назначением `test_fixture` и маркировкой **TEST**; это проверка программы, не бизнес-пилот.

**DONE:** явная миграция0004 сохраняет прежние организации и добавляет `real_only`/OrganizationSource. Оператор может зарегистрировать один источник, mapping и филиал только на пустой активной `unconfigured`-организации; по умолчанию CLI выполняет preflight, применение отзывает прежние сессии атомарно. Ссылка на разрешение — декларация оператора, не проверенное согласие предприятия. Старое SYNTHETIC-демо не переключается в REAL. Импорт проверяет источник, происхождение, филиал, timezone и даты до preview/commit; генераторные поля REAL запрещены. Изменившийся контракт блокирует commit/новое утверждение, сохранённые решения и их точный replay остаются неизменными.

**DONE расчёты/UI:** REAL требует явно выбранный завершённый день в timezone организации и не менее84 непрерывных дней продаж каждого прогнозируемого блюда. Горизонт остаётся один день; точный snapshot должен покрывать каждый нужный ингредиент. Неизвестный остаток не выдаётся за ноль, включая неиспользуемые позиции каталога. Источник, назначение TEST/PILOT и даты сохраняются в задаче/результате; worker проверяет контракт до публикации. Web KK/RU выбирает фактические периоды, даты прогноза и остатка, обновляет покрытие после commit и не подставляет демо-даты в REAL. Экспорт отчёта сохраняет TEST/PILOT/source metadata; он не является каноническим CSV для повторного импорта. Native REAL явно ограничен403 до поддержки этого контракта клиентом.

**DONE исправления по проверкам:** worker больше не завершается из-за SQLite BUSY/LOCKED при захвате задания. Claim/publication повторяются свежими транзакциями с задержкой; результат не вычисляется повторно при блокировке публикации, отмена и claim-time fence сохранены. Другие DB faults не скрываются под retry и завершаются безопасным сообщением. Устранены найденные при регрессии ошибка зависимости `/session/me`, переполнение крайней даты dashboard и устаревший запрет REAL в отчёте offline-адаптера.

**TESTED:** до последних исправлений Python295/295 PASS (89.648s), PostgreSQL runner158/158 PASS (145 PG bodies +2 SQLite backup +11 pure engine;115.55s). Web build PASS, mock Chrome37/37 PASS (2.3min), mobile typecheck и13/13 tests PASS. Live Chrome8/9 PASS (6.3min): correction-сценарий завис после падения worker на SQLite lock. После его перезапуска остальные8 прошли, включая новый TEST→import9CSV→forecast→procurement→approval→export; снимки desktop/mobile просмотрены. После исправлений точечно прошли SQLite contention6/6, worker security11/11, REAL execution19/19 и REAL API12/12. Упавший live-сценарий, финальная общая Python-регрессия и PG после последних worker/engine/API правок **NOT TESTED** из-за остановки пользователем. Команды/границы: [real-platform.json](../artifacts/verification/real-platform.json). Старые результаты не подменяют проверку checkpoint.

До0004 создан private online backup `backups/pre-real-0004-c38b7679800b4d48979a5cfac5419ace.sqlite`, SHA256 `d788f09cd3b37d8d2739866ed513222e0595f572b15554d2d85d91a221d44c79`. После обновления0001–0004 counts всех прежних таблиц, кроме migration marker, совпали;200725 operational rows сохранены, строки7 организаций совпали полностью, зарегистрированных REAL-источников0. Integrity/FK PASS. Новые тесты отдельно проверяют rollback, concurrent startup, SQLite backup/restore и PostgreSQL миграцию. Основная БД не использовалась для браузерных мутаций.

**IN PROGRESS:** коммерческая подготовка остаётся незавершённой. **TODO:** stock movement ledger, heartbeat и восстановление длительных задач, наблюдаемость, эксплуатация и остальные [release gates](../docs/commercial/RELEASE_GATES_RU.md). [Операторская инструкция REAL](../docs/commercial/REAL_DATA_OPERATIONS_RU.md) описывает фактические ограничения, включая однодневную поставку/lead time0 и исторический расчёт на текущих импортированных данных.

**BLOCKED:** полевой пилот и измерение эффекта требуют предприятия; это не мешает дальнейшей технической разработке. **NOT TESTED:** бизнес-данные/экономия, целевой HTTPS deployment, нагрузка/SLA, независимый аудит, native REAL/device runtime. APK/ZIP/research benchmark не пересобраны; полный pg_dump/restore после0004 не повторялся. Конфигурация production и регистрация источника не означают production-ready.

Ниже — история предыдущих блоков; их старые запреты REAL и TODO читать с учётом этого обновления.

## Актуальное продолжение — история импорта и версии данных, 29.09.2026

Продолжена `main` от `5b2468122d59eeeb4832484612ad24210983644b`, без реального предприятия.

**DONE:** явная additive-миграция0003 добавляет ImportEvidence, RecordRevision и ImportReceipt. Preview хранит источник/версию сопоставления, хеш полученного UTF-8 текста, хеш разобранных canonical rows, период, филиалы, счётчики и полноту проверки. Заявленный исходный SHA256 не считается проверенным. Старым загрузкам не приписано вымышленное происхождение. Commit атомарен и идемпотентен; повтор одинаковых строк не создаёт дублей. Изменённые значения требуют режима correction, существующих ключей и причины; поддержаны только daily_sales/calendar/inventory_lots. Версии «было → стало», аудит и квитанция сохраняются вместе. Изменение между preview/commit, включая ABA, блокирует устаревшую коррекцию. Повтор branches не выдаёт доступ к чужому филиалу.

**DONE расчёты/UI:** forecast/procurement сохраняют хеши, версии и выборки входных строк; новый релевантный ряд тоже делает старый расчёт неактуальным. Готовый план с изменённым/непроверяемым источником нельзя утвердить до пересчёта. Прежние результаты, утверждённые решения, CSV и точный idempotent replay не переписываются. В web KK/RU есть история, ссылки из расчёта на загрузку, подтверждение исправления и восстановление результата после потерянного ответа commit. Исходные даты SYNTHETIC сохранены. Исправлен независимый сброс полей пароля при фоновой загрузке settings: формы больше не размонтируются вместе с metadata.

**TESTED:** финальный `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` — **242/242 PASS, 60.489 s**. PostgreSQL runner восьми suites — **109/109 PASS, 73.648 s**: 108 тел тестов PostgreSQL17.11 и один намеренный SQLite backup/restore case; 109 отдельных PG fixture schemas, исходники во время прогона не менялись. [PG report](../artifacts/verification/postgres-import-platform.json). Полные команды и source hashes: [import-platform.json](../artifacts/verification/import-platform.json).

`npm.cmd run build` — **PASS**, 1753 modules, Vite4.72 s. Mock Chrome sessions/imports/account/tenant — **31/31 PASS, 1.3 min**. Live Chrome: **7/8 PASS** в первом прогоне2.6 min; единственный failure — неоднозначный старый селектор сообщения, которое теперь также есть в истории импорта. Селектор ограничен областью результата preview; повторён только `workflow.spec.ts --grep "login → CSV"` — **1/1 PASS,37.1 s**. Все8 различных live-сценариев получили успешный результат; общий live suite после этой правки теста не повторялся. Новый live-сценарий выполняет четыре настоящих worker jobs и проверяет correction → stale approval refusal → replay без дублей → recompute → approve → correction → неизменность старого CSV/решения/idempotent reply. Existing live suite также проверил HGB, роли, onboarding, пароль и responsive. Снимок approved mobile с сообщением об изменившихся входных данных просмотрен; горизонтального overflow страницы нет.

До0003 создан private online backup основной SQLite: `backups/pre-import-0003-ac122a6caab544e0b8fdb691cfae8ed2.sqlite`, SHA256 `e4eba28735e171eb871a01f653dfe5a2d31dca8c5835670894a78e303ae36467`. Integrity/FK PASS. После миграции версии0001/0002/0003; количества строк всех12 прежних таблиц, кроме migration marker table, совпали, в том числе200725 operational rows. Новые sidecars пусты: исторический source не выдуман. Tests отдельно проверяют точное сохранение строк, rollback, concurrent migration и backup/restore.

В ходе проверки исправлены: неполная reference-validation после500 ошибок без признака усечения; возможность расширения branch scope через повтор справочника; password-form initialization race. После backend-исправления повторены Python/PG, после UI-исправления — build/mock browser. API/worker/preview и PG-контейнер остановлены, порты3000/8000 свободны; базы и volumes сохранены. Тестовые credentials, DB, screenshots/traces и backup не входят в Git/ZIP.

**IN PROGRESS:** общая коммерческая подготовка. **TODO:** законченная REAL/date policy по всей цепочке, stock movement ledger, heartbeat/recovery, эксплуатационные gates. [Матрица](../docs/commercial/RELEASE_GATES_RU.md) сохраняет полный объём цели; [runbook импорта](../docs/commercial/IMPORT_OPERATIONS_RU.md) описывает текущие правила.

**BLOCKED:** полевой пилот и измерение эффекта требуют предприятия; это не блокирует локальную разработку. **NOT TESTED:** REAL-импорт по-прежнему запрещён; целевой HTTPS deployment, нагрузка/SLA, независимый аудит, реальная экономия и обновлённый device runtime. APK/ZIP/research benchmark не пересобраны; pg_dump/restore на0003 отдельно не выполнялся. Массовый rollback/удаление, коррекции справочников и журнал складских движений ещё не реализованы. Production-ready не заявляется.

Ниже — история предыдущих блоков; старые TODO/BLOCKED читать с учётом этого обновления.

## Актуальное продолжение — организации и первый запуск, 29.09.2026

Продолжена `main` от `129f140c4bc8e2de002a8fb0f0e6ef0decbda6e1`, без реального предприятия.

**DONE:** Organization и явная миграция0002; metadata/status/timezone/data policy; операторский bootstrap первого admin без демо-записей; suspend/resume с атомарным отзывом сессий, refresh и queued/running jobs. Возобновление их не восстанавливает. API/пароли/worker соблюдают порядок Organization → User → session/job. CLI требует явной существующей БД с поддерживаемой схемой, preflight по умолчанию, `--apply`, скрытый пароль и operator/reason/audit. Migration CLI проверяет конфигурацию до открытия БД.

**DONE UI:** пустая организация получает настройку без branch=1 и чужого имени. После branches CSV обновляются сессия и филиалы без logout; старые ответы прежнего аккаунта игнорируются. Unconfigured не запрашивает операционные данные. Metadata берётся из БД; без истории продажи/выручка — `—`, подтверждённые нулевые продажи — `0`. Даты графика/планов берутся из API, диапазон продаж обозначен как фильтр. OpenAPI/design contracts и [runbook](../docs/commercial/TENANT_OPERATIONS_RU.md) обновлены.

**TESTED:** полный `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` — **196/196 PASS, 44.788 s**. После финального guard версии схемы повторён только затронутый `test_tenant_cli.py` — **10/10 PASS, 0.986 s**; полный suite после этой CLI-правки не повторялся. PostgreSQL runner пяти suites — **64/64 PASS, 50.21 s**: 63 тела тестов PostgreSQL17.11, один backup/restore case намеренно SQLite; все64 fixture setups создали отдельные PG-схемы. Backend не менялся во время PG-прогона. [PG report](../artifacts/verification/postgres-tenant-platform.json).

`npm.cmd run build` — **PASS**,1751 modules,Vite3.32 s. Mock Chrome sessions/imports/account/tenant — **22/22 PASS,28.6 s**. Live Chrome workflow6 + первый tenant1 — **7/7 PASS,48.6 s**, настоящие API/worker и `.cache/tenant-live.sqlite`. Проверены шаблон → CSV → новый branch scope, пустая история, полный synthetic workflow до approval/export, HGB, роли/сессии и responsive. Mobile audit screenshot просмотрен, таблица остаётся внутри scroll region. [Все команды и границы](../artifacts/verification/tenant-platform.json).

До0002 создан приватный online backup основной SQLite: `backups/pre-tenant-0002-c8157ef272ee49aeb1b3a14f88536c25.sqlite`, SHA256 `cc0acff19e2c00d322bc7716d23670c4685ff5c1058ed8d8b97ccdfcf10643fe`; integrity/FK PASS. После upgrade версии0001/0002, backfill7 организаций, количества строк во всех прежних таблицах совпали. Migration fixtures отдельно проверяют точное сохранение строк, rollback DDL/данных/версии, конкурентный запуск и backup → restore в новый путь → upgrade.

Начальная сборка нашла пропущенную JSX-скобку logout — исправлено. Sandbox затем запретил esbuild (`spawn EPERM`); разрешённая локальная сборка прошла. Review исправил запрос запрещённых branches у unconfigured до browser-прогона. API/worker/preview и PostgreSQL-контейнер остановлены; порты3000/8000 свободны, базы/volumes сохранены. `.cache` и backups не входят в Git/ZIP.

**IN PROGRESS:** общая коммерческая подготовка. **TODO:** REAL/provenance, повторяемый импорт/corrections/reconciliation, далее stock ledger, heartbeat и эксплуатационные gates. [Матрица](../docs/commercial/RELEASE_GATES_RU.md) сохраняет полный незавершённый объём.

**BLOCKED:** реальные пилотные метрики требуют бизнеса; локальная разработка доступна. **NOT TESTED:** production HTTPS/deployment, нагрузка/SLA, независимый аудит, интерактивный CLI человеком, бизнес/экономия, device runtime/APK. Research benchmark и финальный ZIP не пересобирались. PostgreSQL backup verifier сравнивает полный набор migration markers, но pg_dump/restore повторно не запускался. REAL-импорт запрещён; production-ready не заявляется.

Ниже — история предыдущих блоков; её TODO/BLOCKED не заменяют актуальное состояние выше.

## Актуальное продолжение — пароли и PostgreSQL, 29.09.2026

Предыдущий блок классифицирован как **progress**: два коммита `e495268`, `1bba8ba` отправлены в origin/main, состояние проверено чистым. Общая цель выхода на рынок остаётся активной; [матрица коммерческих условий](../docs/commercial/RELEASE_GATES_RU.md) сохраняет её полный объём.

**DONE:** смена собственного пароля в web KK/RU для всех ролей и API `/account/password`; безопасная операторская CLI `scripts/manage_password.py` с dry preflight по умолчанию и скрытым двойным вводом при `--apply`. Замена пароля, отзыв web/native/refresh и отмена pending jobs атомарны; login/refresh берут ту же User-блокировку, чтобы старые credentials не пережили reset. Оператор указывает точную организацию/пользователя, свой ID и причину, не меняет active/role/branches. Ошибки валидации credential routes не возвращают входные секреты. API schema/OpenAPI и design map/copy обновлены; миграция не нужна.

**TESTED:** `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` — **157/157 PASS, 27.926 s**. `npm.cmd run build` — PASS, 1750 modules, 3.51 s после исправления accessible name. `npm.cmd run test:e2e -- tests/e2e/account_security.spec.ts tests/e2e/sessions_imports.spec.ts --reporter=line --output=.cache/account-security-e2e-final --timeout=30000` — **14/14 PASS, 21.8 s**, mock API. Реальный `workflow.spec.ts` на отдельной SQLite-базе/API/worker — **6/6 PASS, 33.3 s**, включая login → CSV validation/commit → sales → baseline/HGB forecast → procurement → approval/stale conflict → audit/export, branch scope, offline/network, KK/RU и смену пароля с отказом старого login/web/native/refresh. Скачанный CSV отдельно прочитан: 23 строки, approved version 2, SYNTHETIC, 12 purchase lines, целые packs, суммы строк соответствуют packs × pack_qty × unit_cost; итог 87513.2 при бюджете 150000.

Docker Desktop удалось запустить, использованы существующие образы без скачивания. `python -X utf8 scripts/verify_postgres_security.py` — **27/27 PASS** (tenant16 + worker11, 25.994 s), `python -X utf8 scripts/verify_postgres_security.py --suite test_password_security.py --report-name postgres-password-security.json` — **12/12 PASS, 11.585 s** на финальном password service. Реальный PostgreSQL **17.11**, новые тестовые базы и отдельная схема на тест; исходные operational DB/volumes не изменялись. Первоначальный PostgreSQL password12 прогон был повторён только после добавления защиты audit metadata. Это снимает предыдущую локальную Docker/PG блокировку. Артефакты: [postgres-security](../artifacts/verification/postgres-security.json), [postgres-password-security](../artifacts/verification/postgres-password-security.json).

Начальная browser-проверка новой формы выявила примешивание length hint к accessible name поля; исправлено `aria-labelledby`, повтор14 PASS. При просмотре mobile screenshot обнаружен кадр посередине CSS-перехода sidebar; capture и проверки закрытого/открытого меню уточнены. Результат отдельного responsive-повтора записывается в [account-security.json](../artifacts/verification/account-security.json). Трассы, screenshots с сессиями, credentials и тестовые БД остаются в `.cache`, вне Git/ZIP.

**IN PROGRESS:** коммерческая подготовка целиком, особенно tenant lifecycle, отдельная граница REAL/provenance, stock ledger и эксплуатация.

**TODO:** следующая конкретная часть — tenant model/bootstrap с миграцией, status/timezone/data policy и проверяемым первым доступом. Полный список неизменённых требований и evidence gaps — в release gates.

**BLOCKED:** бизнес-пилот и измерение эффекта требуют реального источника и согласований владельца; техническая разработка может продолжаться без них.

**NOT TESTED:** реальный HTTPS deployment, нагрузка/SLA, независимый security audit, email reset, интерактивный ввод recovery CLI человеком (в tests он имитируется), native экран смены пароля и device runtime, реальные бизнес-данные и эффект. APK, ZIP, research benchmark и production backup в этом блоке не пересобирались. REAL импорт по-прежнему запрещён.

## Предыдущий блок — локальная коммерческая основа, 29.09.2026

Пользователь поручил улучшать коммерческую основу без реального бизнеса. Работа продолжена от `f0b835496ae639149bd14adb7dddbddc1cf9f947` в существующей `main`. После сообщения о 15% недельного расхода пользователь разрешил текущий блок работ; прежняя остановка на 10% не означает отмену этого поручения.

**DONE:** права analyst приведены к чтению в API и web KK/RU; импорт ограничен ролью. Изменение доступа отзывает сессии и атомарно отменяет queued/running jobs с аудитом. Worker повторно проверяет организацию/филиал/роль и источник, не публикует отменённые или устаревшие вычисления, не раскрывает текст исключений. Добавлены проверки конфигурации до открытия БД, secure logout cookies, HSTS в production, безопасный отказ при некорректном Content-Length и запрет demo seed в production. Исправлены повреждённые CSV-заголовки и честность aggregate summary при частичном сканировании/дубликатах. Контракты обновлены; схема БД и модели прогнозирования не менялись.

**TESTED:** финальный `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` — **131/131 PASS, 28.061 s** (19 API, 14 engine, 4 backup, 16 config, 5 import parser, 10 packaging, 28 POS adapter, 3 research guards, 5 security settings, 16 tenant isolation, 11 worker security). `npm.cmd run build` — PASS, 1749 modules, 9.61 s. `npm.cmd run test:e2e -- tests/e2e/sessions_imports.spec.ts --reporter=line --output=.cache/commercial-e2e-rerun --timeout=30000` — **8/8 PASS, 10.0 s**, Chrome на собранном Vite preview, API замокан. Проверены роли, KK/RU read-only controls, session recovery и import/session races. Это не полный browser workflow с настоящим API. API suite содержит настоящий forecast → procurement → export; специальные worker race-тесты используют stub вычисления и реальные SQLite-транзакции. `python scripts/generate_contracts.py` и `git diff --check` — PASS. Проверка секретов без изменения старого отчёта: `python scripts/check_secrets.py --no-report` — 0 findings.

Первый CLI browser run не стартовал из-за `spawn EPERM`; расширенный запуск Chrome затем получил 8 failures из-за той же ошибки у sandbox Vite dev. Сервер заменён на уже собранный `npm.cmd run preview -- --strictPort --configLoader native`, повтор прошёл. Оба созданных для проверки web-процесса остановлены. В ходе разработки также исправлена коллизия имени settings с endpoint. Итоговые результаты относятся к исправленному коду. Подробности: [commercial-hardening.json](../artifacts/verification/commercial-hardening.json).

**IN PROGRESS:** коммерческая готовность в целом; текущий блок локальных исправлений закончен.

**TODO:** проверить новую сериализацию отзыва/публикации на PostgreSQL; полный browser workflow на обновлённых API/worker; отдельное создание tenant/первого администратора и сброс пароля; heartbeat для долгих задач. Следующие продуктовые этапы — multi-day forecast и журнал движения запасов с миграциями и отдельной проверкой научных допущений.

**BLOCKED:** текущий PostgreSQL runtime недоступен — Docker Desktop Linux engine pipe отсутствует. Реальный пилот требует предприятия и согласованных данных; их пока нет. Это не блокирует дальнейшую локальную разработку.

**NOT TESTED:** новые изменения на PostgreSQL, реальный HTTPS deployment, нагрузка и независимый аудит, полная browser цепочка с реальным API после этих изменений, обновлённый device runtime. APK, research benchmark и source ZIP в этом блоке не пересобирались; их старые артефакты не содержат текущие server/web изменения. REAL импорт по-прежнему запрещён.

## Исторический снимок — 25.09.2026

Следующие разделы сохранены как история. Их старые TODO, счётчики и ограничения запуска не заменяют актуальный статус выше. Android-отчёт и первый коммерческий data contract уже закоммичены до текущего блока.

Состояние: 25.09.2026, локальная работа возобновлена по прямому запросу пользователя. Codex Cloud отменён. Проект и Git history сохранены; текущее продолжение идёт в `main`, origin — PRIVATE `bltangenss/asboljam-diploma`.

## DONE

Прочитаны и сверены все 14 исходных приложений, включая дубликаты. Реализована цепочка login → CSV preview/validation/commit → sales → forecast worker → recipes/requirements/inventory → procurement MILP → manager decision → audit/export. Данные остаются SYNTHETIC, история до 31.12.2025, целевой день и snapshot 01.01.2026. Исходники Downloads не менялись.

| Этап | Реальное состояние |
|---|---|
| A — repository/environment/DB/auth | Git/private origin; SQLite и PostgreSQL17; migration0001; web/native auth, роли и scope реализованы |
| B — CSV/sales/references | Девять строгих схем, templates, preview/transaction/duplicates/oracle guards; продажи и справочники |
| C — forecast | Две baseline модели и HGB/quantiles; общий test, реальные метрики/provenance, отдельный worker |
| D — ingredients/inventory/procurement | Yield один раз, годные партии, integer packs/MOQ/budget/storage/lead time, Decimal recheck и явный дефицит |
| E — approval/audit/export | Причина/version/deficit acknowledgement; атомарное решение, idempotency и audit |
| F — frontend | Web KK/RU, responsive, loading/empty/error/offline/stale; графики, users/roles UI |
| G — regression/security | Python59, PostgreSQL19 и отдельные packaging10 PASS; реальный CUA workflow PASS в описанном объёме; CLI Playwright 0/11 заблокирован средой |
| H — Docker/deployment | Linux images и четыре сервиса проверены, 77 HTTP checks и отдельный pg_dump/restore PASS; production rollout не заявлен |
| I — enterprise adapter | Offline POS CSV mapping и 19 tests готовы; реальные данные/договор источника отсутствуют, importer SYNTHETIC-only |
| J — native | Expo55 client, typecheck, 13 session tests, Android JS export, локальные x86 и arm64-v8a debug APK PASS; устройство/Store release не проверялись |

## IN PROGRESS

- При текущем возобновлении пользователь установил порог: остановить работу и спросить о продолжении при **10% использованного лимита Codex** (90% остаётся). Перед Android-сборкой расход составлял 2%. Это лимит аккаунта, а не оценка готовности проекта.
- Создан пакет промптов для коммерческого развития в `docs/commercial_prompts/`: главный контекст и пять этапов от discovery/data contract до пилота и коммерческой приёмки. Это план следующей работы; реальные данные, multi-tenant production rollout и платный пилот ещё не выполнены.
- Этап 1 коммерческого плана начат локально: добавлены [договор данных](../docs/commercial/DATA_CONTRACT_RU.md), discovery-чеклист, пример POS mapping и безопасная aggregate quality summary в offline dry-run адаптера. Реальный источник, ссылки на справочники и application commit для `REAL` остаются вне текущей границы.
- После решения пользователя продолжить APK выполнены `scripts/build_android_debug.ps1 -Architecture x86` и `scripts/build_android_debug.ps1 -Architecture arm64-v8a`. [Текущий статус](../artifacts/verification/android-build.json): `passed` для arm64-v8a; APK скопирован в `releases/AsBoljam_Debug_arm64-v8a.apk`. x86-вариант сохранён как `releases/AsBoljam_Debug_x86.apk`.
- Синхронизация документации после Android APK. Финальный source ZIP остаётся `releases/AsBoljam_Final.zip`; APK не включается в source ZIP.

## TODO

Сделать commit и обычный push обновлённого Android-отчёта. Повторить полный Playwright suite после устранения запрета запуска его subprocess. При необходимости собрать release APK или `x86_64`; текущие APK — debug development builds под `x86` и `arm64-v8a`. Не повторять уже прошедшие тяжёлые проверки без изменений соответствующего кода.

Упаковщик по умолчанию берёт точные blobs чистого Git checkout. Явный `--working-tree` проверяет снимок tracked/untracked nonignored файлов и записывает `source_commit: null`, `base_commit: HEAD`, `includes_uncommitted_changes: true`; он не создаёт commit и не доказывает push. Фактические количество файлов и SHA256 финального архива фиксируются выводом упаковщика и sidecar после финального commit.

## BLOCKED

- Историческая блокировка `.git/index.lock` снята пользователем через полный доступ к рабочей среде. `git add` и новые локальные коммиты успешно создаются; итоговый hash и push фиксируются после документального коммита.
- `npm.cmd run test:e2e`: 0 из 11 тестов выполнено; `spawn EPERM` в `child_process.fork / WorkerHost.startRunner`. Расширенный повтор автоматически отклонён политикой `sandbox_approval=false`. [Результат](../artifacts/verification/browser.json). Отдельный успешный CUA workflow не является PASS полного Playwright suite.
- Для live enterprise/POS необходимы реальные обезличенные данные, контракт единиц/валюты и доступ к источнику; их не предоставляли. Offline adapter не является внедрением.
- iOS/Store release/signing требует целевой платформы и внешних аккаунтов. Эти действия не выполнялись.

## TESTED

| Команда / проверка | Подтверждённый результат |
|---|---|
| `python -X utf8 -m unittest discover -s tests -p "test_*.py" -v` | 59/59 PASS, 20.364 s; [python.json](../artifacts/verification/python.json) |
| `python scripts/verify_postgres.py` | PostgreSQL17.11, 19/19 API PASS, 24.341 s; [postgres.json](../artifacts/verification/postgres.json) |
| `python scripts/verify_runtime.py` | 77 HTTP checks PASS, nginx и отдельный worker; [runtime.json](../artifacts/verification/runtime.json) |
| `python scripts/verify_postgres_backup.py` | Новая restored DB, table counts/password hashes/migration marker совпали; [postgres-backup.json](../artifacts/verification/postgres-backup.json) |
| Docker Compose builds/runtime | PASS, services/health/API proxy/SPA fallback; [docker-state.json](../artifacts/verification/docker-state.json) |
| Windows `scripts/start.ps1`, `scripts/stop.ps1` | PASS, API/web200 и закрытые после stop порты; `-Install` отдельно не запускался |
| `npm run build` | TypeScript/Vite7.3.6 PASS, 1749 modules, 8.19 s; [web-build.json](../artifacts/verification/web-build.json) |
| `python scripts/run_research.py` | 9 forecasts/36 plans, 35.085184 s, все constraints_valid; код/данные SHA сохранены |
| Mobile `npm run typecheck`, `npm test` | PASS, 13/13, 455.844 ms; [mobile-source.json](../artifacts/verification/mobile-source.json) |
| Mobile `npm run export:android` | Metro/Hermes PASS, 588 modules, 20.831 s; это JS export, не APK |
| `scripts/build_android_debug.ps1 -Architecture x86` | PASS, Gradle `:app:assembleDebug` за 4m04s, APK 60911179 bytes, SHA256 `73a0e4c3a56fe7d2c95ea830771f8c4b4f9dc820502a4953f404d4af220e82b2`; [android-build-x86.json](../artifacts/verification/android-build-x86.json) |
| `scripts/build_android_debug.ps1 -Architecture arm64-v8a` | PASS, Gradle `:app:assembleDebug` за 4m54s, APK 59830847 bytes, SHA256 `fd9e925e090e05e2285351c02e86564bc2aa5b23bde47887af27b51e85f0f82d`; [android-build.json](../artifacts/verification/android-build.json) |
| APK integrity/signature | Для обоих APK ZIP CRC PASS, AndroidManifest present, 8 dex files; `apksigner verify --verbose --print-certs` PASS via APK Signature Scheme v2, debug certificate |
| `python -X utf8 -m unittest discover -s tests -p test_package_release.py -v` | Отдельные 10/10 PASS, 3.052 s; временные fixture-архивы, финальный ZIP не создан; [packaging-tests.json](../artifacts/verification/packaging-tests.json) |
| Codex in-app browser / CUA с реальным API и отдельным worker | PASS в перечисленном объёме: login → CSV validation/commit → sales → baseline forecast → procurement → approval → audit/download event; recipes/inventory, второй филиал, RU, dashboard 360 px, logout; [browser-cua.json](../artifacts/verification/browser-cua.json) |
| `python -X utf8 -m unittest discover -s tests -p test_pos_adapter.py -v` | 21/21 PASS после добавления aggregate quality summary; [commercial-stage1.json](../artifacts/verification/commercial-stage1.json) |
| Offline dry-run sales/inventory fixtures | Оба synthetic fixture PASS, диапазон дат, origin, units и `database_write=false` зафиксированы в [commercial-stage1.json](../artifacts/verification/commercial-stage1.json) |
| `python scripts/generate_contracts.py` | Manifest/design contracts синхронизированы с фактическим кодом |
| `python scripts/check_secrets.py` | Последняя проверка 154 candidate files, 0 findings; финальная проверка перед ZIP отдельно |

59 Python tests = 19 API + 14 engine + 4 backup + 19 POS adapter + 3 research-origin guards. Последнее исправление row lock при предоставлении доступа к импортированному филиалу уже включено в Python59/PostgreSQL19. После этих проверок соответствующий API/ML code не менялся, повторный тяжёлый прогон без причины не выполняется. Новые 10 packaging tests выполнены отдельно; общий набор из 69 тестов повторно не запускался.

CUA использовал собранный Vite preview с `--configLoader native`, новую ignored SQLite DB и настоящий worker, без mock API. Прогноз показал 28 исторических точек и 0 baseline-интервалов. План: 10 ингредиентов, 87513.2 ₸ при бюджете 150000 ₸, 0 дефицитных ингредиентов; причина решения видна в аудите. После проверки её browser/API/worker/preview остановлены; demo база не менялась.

## NOT TESTED

Полный текущий Playwright suite не выполнен из-за ограничения среды. В CUA не повторялись offline/network injection, stale approval race, analyst role и HGB chart; при нулевом дефиците не требовался deficit acknowledgement. Наблюдались download event и HTTP 200, но скачанные CSV bytes отдельно не проверялись. Снимок dashboard 360 px не является полным visual regression или accessibility audit. APK installation на устройство, Android/iOS device runtime, OS SecureStore, IPA/release signing/Store publishing, production TLS/load/SLA/monitoring и независимый security audit не проверены. `adb devices` не показал подключённых устройств. Cloud setup/verify именно в Codex Cloud не запускались; Cloud отменён. Windows launcher install branch и Linux desktop launchers целиком не проверялись. Production PostgreSQL restore отдельно от выполненного локального Docker restore не заявляется.

## История последней остановки и возобновления

Перед паузой шесть browser session/import-race checks прошли; workflow превысил 180 s, остальные четыре сценария не завершены. Пользователь остановил работу; серверы были выключены. При возобновлении trace показал 119.09 s ожидания прогноза и 25.97 s закупки; approval/export состоялись, общий timeout исчерпан при последующих UI/screenshots. Этот run остаётся FAILED/interrupted, а не PASS. Подробности: [browser-interrupted.json](../artifacts/verification/browser-interrupted.json).

Cloud handoff был подготовлен, но task не создан: штатный CLI сообщил `environment_repo_access_failed`. Пользователь затем отменил Cloud и явно возобновил локальный план. Эта облачная зависимость больше не является условием завершения локальной работы.
