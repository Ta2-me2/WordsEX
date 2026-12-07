# Этап Я6. Словари: загрузка и попап — план

## Context

Я5 собрал словари 27 языков (`public/dictionaries/<язык>.json.gz` и `.meta.json`, 66,4 МБ вместе с английским) и поиск по языку (`lookup(reader, token, lang)`, `functionWord(key, lang)`). Но расширение их пока не использует. В IndexedDB лежит только английский словарь (`dictionary`/`forms`, схема v4). Попап на неанглийской дорожке показывает строку Chrome (`popup.ts`, `foreign`), «+» там есть только с ключом (п. 280). `collection.add` и `refine` словарь у таких слов не спрашивают.

Я6 подключает словари: словарь языка видео грузится в базу и попап показывает слово из него, без ключа и без сети.

**Решения пользователя (07.12.2026):**
1. Попап на неанглийской дорожке: над переводами серая строка с начальной формой и родом (`ist` → «sein», `Zeile` → «die Zeile»). Строка есть, только если она что-то добавляет. IPA в попапе не показываем (п. 128), она уходит со словом по «+». Критерий этапа меняется на этот.
2. Прогресс загрузки — в попапе (под строкой Chrome: «German dictionary: 40 %») и в панели «Серия».
3. «+» на неанглийской дорожке — без ключа, как у английского. Начальную форму, род, IPA и переводы даёт словарь, с ключом ИИ потом уточняет значение.
4. Этап делится на **Я6a** (загрузка) и **Я6b** (попап, «+», «О расширении»). Каждая часть — своя сессия.

Первый шаг каждой сессии: план — в `docs/plans/Ya6.md`, в ROADMAP у Я6 уточнить «Входит» и «Готово, когда» (с разбивкой).

---

## Я6a. Загрузка словаря языка и поиск по нему в фоне (эта сессия)

**Готово, когда:** при первом немецком видео (немецкий среди изучаемых) словарь `de` сам загружается в IndexedDB, прогресс виден в попапе и в «Серии». Словарь той же версии повторно не грузится, новой — перезаливается. Язык убрали из изучаемых — его словарь удалён из базы. Фон отдаёт статьи немецкого словаря на `lookupWords(words, "de")`. Английский работает как раньше. Время загрузки de, fi, tr в Chromium записано.

> **Поправка по ходу Я6a (замер):** строка на статью писалась ~20 тыс. строк/с — de 30 с, fi 83 с, tr 63 с. Сделано иначе, чем ниже: статьи и формы — корзинами по хешу ключа (`[lang+bucket]`, 4 096 и 8 192 на язык), запись — одной транзакцией. Итог: de 1,1 с, fi 3,6 с, tr 3,8 с (DECISIONS п. 283).

### Хранение — схема v13 (`src/db/schema.ts`)
- Новые таблицы `langLemmas: "[lang+lemma]"` и `langForms: "[lang+form]"`. Строка — `{ lang, lemma, ...entry }` и `{ lang, form, lemmas }`. Таблицы английского (`dictionary`, `forms`) не трогаем, у Dexie старые версии не переписываем.
- `meta["dictionary:<lang>"]` = `{ version, loadedAt, rows }` — как у английского (`MetaRow`).

### Загрузка (`src/db/dictionary.ts`)
- `ensureLangDictionary(db, lang, version, load, onProgress, now)`. Если `meta` той же версии — ничего не делает. Иначе: удаляет из `meta` запись языка и диапазон `[lang, minKey]..[lang, maxKey]` обеих таблиц, потом `bulkPut` пачками по 5 000 и `onProgress(done/total)` после каждой. **Запись `meta` — последней.**
- В отличие от английского — пачки идут отдельными транзакциями, а не одной: у tr 1,2 млн форм, у fi 1 млн. Целостность держит `meta`: читатель видит язык только при записи той же версии, а оборванная загрузка начинается заново с удаления диапазона. Решение — в DECISIONS.
- `removeLangDictionary(db, lang)` — диапазон и запись `meta`.
- `langDictionaryReader(db, lang): DictReader` — `bulkGet` по `[lang, lemma]`, поле `lang` из ответа убирается. Им же пользуется `lookup(reader, token, lang)` из `core/dictionary.ts`, сам поиск не меняется.

### Фон (`src/entrypoints/background.ts`, `src/db/serve.ts`, `src/db/messages.ts`)
- Новый модуль `src/adapters/dictionaries.ts` (фон):
  - `ensure(lang)`. Язык не среди изучаемых, английский или нет в `DICT_LANGS` — `none`. Иначе читает `dictionaries/<lang>.meta.json`, на каждый язык одна загрузка (`Map<lang, Promise>`), языки грузятся по очереди.
  - Состояние — в `storage.local` `words-ex:dicts`: `{ de: { state: "loading", done: 0.4 } | { state: "ready" } | { state: "error" } }`. Обновляется после каждой пачки; вызов API продлевает жизнь service worker при долгой загрузке fi и tr.
  - Старт фона: состояния `loading` снимаются (транзакции уже откатились), удаляются словари не изучаемых языков.
  - Смена `words-ex:learning` (`onSettingsChange`): удаление словарей снятых языков.
- `fetchJson` — путь `dictionaries/<lang>.json.gz` (тип `PublicPath`, при необходимости приведение).
- Сообщения:
  - `ensureDict { lang }` — возвращает состояние.
  - `lookupWords { words, lang? }`. Без `lang` или `en` — прежний путь (ждёт английский словарь). У другого языка: словарь готов — ищет по нему, иначе сразу `{}` и не ждёт: попап в это время показывает Chrome и прогресс.
- Порт `WordLookup` (`src/core/ports.ts`): `lookupWords(words, lang?)`, `ensureDict?(lang)`, `dictState?(lang): ReadonlySignal<DictState>` (сигнал по ключу `storage.local`). Реализация — в клиенте `src/db/messages.ts`.

### Попап и «Серия» — только прогресс
- `createPopup` (`src/core/overlay/popup.ts`): у `foreign` появился язык — один `ensureDict(lang)`. Если состояние пропало (фон перезапустился), запрос повторяется. Пока `loading` — в `PopupView` новое поле `dictProgress`, `WordPopup.tsx` рисует под строкой Chrome серую строку «German dictionary: 40 %» / «Словарь (немецкий): 40 %» (`t()`, название — `Intl.DisplayNames` из `languages.ts`). Карточку и статьи до Я6b не трогаем.
- `Episode.tsx` / `episode-status.ts`: строка `episode-dictionary` — пока язык видео грузится; `ready` — строки нет.

### Тесты Я6a
- **Модульные** `tests/unit/dictionary-lang-db.test.ts` (`fake-indexeddb/auto`, как `library.test.ts`):
  - загрузка небольшого немецкого словаря, затем `lookup(langDictionaryReader(db,"de"), "ist", "de")` → sein, `Zeile` → zeile с `head` и `g`;
  - та же версия — `false` и без `load`; новая — замена только `de`, `fr` и английский не задеты;
  - `onProgress` растёт и кончается на 1;
  - `load` падает посреди пачек — `meta` нет, читатель ничего не видит, следующий `ensure` грузит заново;
  - `removeLangDictionary` удаляет только свой язык;
  - `was` в `de` и `en` не пересекаются.
- `library.test.ts`: «схема 12 → 13» — данные на месте, новые таблицы пусты.
- Модуль фона (`dictionaries.test.ts`, подделки `fetch` и `storage`): одна загрузка на язык при двух `ensure`; не изучаемый → `none`; снятие языка удаляет словарь; старт снимает `loading`; `lookupWords(…, "de")` во время загрузки → `{}` сразу.
- `popup-lang.test.ts`: `ensureDict` один раз на язык и повтор после пропажи состояния; `dictProgress` в виде; английская дорожка `ensureDict` не зовёт.
- **E2E «Я6a:»** (`tests/e2e/youtube.spec.ts`, двойник `e2ya-de`, изучаемые `["de"]`):
  - в логе фона «словарь de … загружен»; `readDb(context, "meta", "dictionary:de")` — версия из `de.meta.json`;
  - повторное открытие ролика — без второй загрузки;
  - изучаемые → `["en"]`: строки `de` из `langLemmas` пропали;
  - прогресс: строка «Серии» исчезла после загрузки (сами проценты проверяют модульные тесты: загрузка в e2e идёт секунды).
- **Замер** — e2e под флагом `DICT_TIMING=1`, по умолчанию пропускается: время загрузки de, fi, tr в логе, итог — в ROADMAP «Итог Я6a».

---

## Я6b. Попап, «+» и «О расширении» по языку

**Готово, когда:** на немецком ролике попап без ключа и без сети показывает начальную форму с родом и значение из словаря (`Zeile` → «die Zeile», «строка»; `ist` → «sein», «быть»); «+» без ключа сохраняет `Zeile` с IPA и `learning: de`. «Meanings in» English — английское значение, другой язык или нет русских слов — строка переводчика. Английский попап — как раньше.

### Карточка (`src/core/word-card.ts`)
- `wordCard(word, entries, meanings, learning = "en")`. Везде `functionWord(langKey(learning, word), learning)`. `ru` — русские слова словаря языка, как сейчас. `en` — `englishCard` (английские значения). Другой язык — `unknown` (строка переводчика). Артикль — пометка «article». При `learning = "en"` поведение побайтно прежнее.
- `lemmaLine(word, entries, lang): string | null` — серая строка:
  - написание — `head ?? lemma` первой статьи;
  - род — артиклем, где он однозначен: de der/die/das; es el/la; fr le/la; it il/la; pt o/a; nl de/het; sv, da en/ett, et; nb en/ei/et; el ο/η/το. Иначе — пометкой «· f» (ru, pl, cs…) или без рода (`m/n`);
  - строка есть, если лемма не равна слову (`langKey`) или есть род. Иначе `null`.
  - тип `WordCard` получает необязательное поле `lemma?: string`.

### Попап (`src/core/overlay/popup.ts`, `WordPopup.tsx`)
- Словарь языка готов (`dictState`): статьи реплики — `lookupWords(tokens, lang)`; `foreignView` уходит, путь общий с английским: `wordCard(…, meanings, lang)`, `fallback`, если `unknown`. Пока не готов — прежний `foreignView` и прогресс из Я6a.
- Словосочетание (`findPhrase`) — с языком; кэш `phrases` — по ключу `lang:phrase`.
- «+» — без условия `foreignSaves` (`scene.asks` остаётся только для уточнения). `target()` берёт лемму из статей языка.
- `WordPopup.tsx`: строка `card.lemma` над переводами (`data-testid="word-lemma"`, серая, мельче); стиль — в `popup-style.ts`.
- Practice (`src/core/practice/ui/popup.tsx`) получает всё через тот же `createPopup` — проверить, что `PopupWords` передаётся с новыми полями.

### Коллекция (`src/core/collection.ts`)
- `add` и `refine` для любого `learning`: `lookupWords([term], learning)`, `wordCard(…, learning)`, IPA из статьи.
- `baseForm` — `head ?? lemma` (немецкое существительное — «Zeile» с заглавной); `termLemmas` — без изменений (ключ в нижнем регистре).

### «О расширении» (`src/entrypoints/sidepanel/About.tsx`)
- «Dictionaries: English Wiktionary — English and 27 other languages, via kaikki.org…», лицензии прежние. Список языков — названиями из `DICT_LANGS`.

### Документы
- SPEC F5 (строки про неанглийскую дорожку и «Meanings in»), §5 «Словарь» (загрузка по языку, v13), таблицы схемы.
- DECISIONS: п. 283 (Я6a — хранение, пачки с `meta` последней, состояние в `storage.local`, удаление по изучаемым), п. 284 (Я6b — строка леммы с родом, «+» без ключа, отменяет часть п. 280).

### Тесты Я6b
- **Модульные:**
  - `word-card.test.ts`. de+ru: `Zeile` → «строка», «строчка»; `ich` → «я» (свой перевод); `der` → article; de+en → «in a text or table»; de+fr → `unknown`; лемма без русских слов → `unknown`. `lemmaLine`: `ist` → sein, `Zeile` → die Zeile, `zeilen` → die Zeile, `Haus` → das Haus, es `casa` → la casa, ru `книга` → «книга · f», `vierte` (лемма = слово, рода нет) → `null`. Английские случаи — прежние ожидания без правок.
  - `popup-lang.test.ts`: словарь готов — карточка из немецкого словаря, `fallback` не зовётся, «+» без `scene`; не готов — строка Chrome и прогресс; Meanings in French — строка Chrome и строка леммы.
  - `collection.test.ts`: `add` немецкого — `term: "Zeile"`, `lemmas: ["zeile"]`, IPA, `generalMeanings`; `refine` с `learning: de` — по немецкому словарю.
  - `meanings-any.test.ts` — ожидания для неанглийской дорожки поправить под словарь.
- **E2E «Я6:» — критерий этапа** (`youtube.spec.ts`, `e2ya-de`, изучаемые `["de"]`, без ключа):
  1. Ждём «словарь de загружен» и перевод реплик, потом `context.setOffline(true)`.
  2. Наводим на `Zeile` → в попапе `word-lemma` «die Zeile», первая строка «строка», нет «ru: Zeile» (подделка Chrome пишет `ru: …`).
  3. `ist` → «sein», «быть».
  4. «+» есть, жмём → `readDb(context, "words", …)`: `term: "Zeile"`, `ipa: "/ˈt͡saɪ̯lə/"`, `learning: "de"`.
  5. Сетевых запросов после `setOffline` нет (журнал `page.on("request")` — только `chrome-extension://`). Если `setOffline` мешает двойнику YouTube, то же проверяем по журналу запросов без него.
- Второй E2E: «Meanings in» English → `Zeile` → «in a text or table»; French → «fr: Zeile» и строка леммы.
- **Прежние E2E, которые поменяются:** Я3 «немецкий ролик без ключа… попап — строка Chrome без «+»» (теперь словарь и «+»); Я4b «немецкий без ключа — без «+»»; немецкие тесты Netflix 1004 и сайта `l3-de` — если проверяют попап. Ожидания правим в той же сессии и называем в итоге.
- `npm run check` и полный `npm run e2e`.

### Ручная проверка (Dia, пользователь)
- Немецкий `lrrBNFqG1oI` при изучаемом de, без ключа: первая загрузка видна в попапе и «Серии». Попап: `ist` → sein, существительные с артиклем, «+» уносит слово с IPA. Сеть выключена — то же.
- Испанский или французский ролик — то же. Английский ролик — как раньше.

## Что не входит
- Подсветка известных слов Words по языку и профили — Я7.
- Коллекция и подсветка сохранённых по языку (`savedFor` пока не смотрит `learning`: немецкое `die` и английское `die` могут совпасть) — Я8.
- Экспорт, OCR, импорт известных — английский словарь, как сейчас (Я7, Я8).
- Немецкие сложные слова — в v1 не делятся (п. 272).
