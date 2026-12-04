# План этапа Я1. Модель языков: настройки и типы

> Исполнителю: решения приняты. Не сходится с кодом — остановиться и спросить. Не коммитить без просьбы, библиотеки не ставить, без workflow и сабагентов. Код Words не трогать.
> Перед началом: ROADMAP «Блок Я» и «Этап Я1», SPEC F12 «Язык», F17, §5; DECISIONS п. 262–272.

## Context

EX знает только английский как изучаемый язык и `en`/`ru` как язык значений: литералы `"en"` и `"ru" | "en"` разбросаны по типам, а в листе «Language» изучаемый язык нельзя поменять. Я1 закладывает основу блока Я: каталог 31 языка Words, настройку «изучаемые языки» (несколько), тип `LangCode` вместо литералов и язык у слов коллекции в Dexie. Поведение для английского не меняется — дальше на этом стоят Я2–Я8.

**Размер:** одна сессия. Если она затянется, можно разбить: **Я1a** — шаги 1–3 и e2e, **Я1b** — шаги 4–5.

## Решения пользователя (04.12.2026)

1. **«Meanings in» пока только English / Russian.** Типы и хранилище принимают любой из 31, но лист показывает только языки из `MEANINGS_READY = ["en", "ru"]`. `meaningsOf` принимает только их же: если в хранилище окажется что-то другое, получится `ru`. Остальные языки откроет этап, на котором для них заработает перевод (Я3/Я4): там нужно дописать одну строку.
2. **Изучаемые языки — список с галочками** в листе «Language»: строка «Learning: English, German ⌃⌄», список 31 языка с прокруткой. Клик ставит или снимает галочку, список при этом не закрывается. Последнюю галочку снять нельзя.
3. **Язык записи в дневнике хранится в `trackKey`** (`…:de.human`), отдельного поля нет. Новая версия Dexie дописывает язык только словам коллекции (у них `trackKey` нет). Это отступление от текста ROADMAP: исправить там «Входит».

## Шаги

### 1. `src/core/languages.ts` (новый, без зависимостей от DOM)
- `LANG_CODES` — 31 код в порядке `LanguageCatalog.codes` (`as const`), `type LangCode`, `isLangCode(v)`.
- `langName(code, ui: UiLang)` — `Intl.DisplayNames([ui], { type: "language" })`, первая буква заглавная (по-русски Chrome отдаёт «немецкий»), кэш по `ui`.
- `sortedCodes(ui)` — по названию через `Intl.Collator(ui)`, как `sortedCodes` в Words.
- `isRtl(code)` — `ar`, `he` (из 31 справа налево пишутся только они). Пригодится оверлею на Я2+.
- `langOfTrackKey(trackKey)` — через `parseTrackId` из `src/core/video.ts`: берём базовый тег (`en-US` → `en`); не из каталога — `null`.
- `MEANINGS_READY: readonly LangCode[] = ["en", "ru"]` с комментарием, какой этап расширяет список.

### 2. Настройки — `src/core/i18n.ts`
- `MeaningsLang` убрать, вместо него `LangCode` (импорты в `scene.ts`, `word-card.ts`, `practice/time.ts`, `LanguageSheet.tsx`). `isMeaningsLang`/`meaningsOf` принимают только коды из `MEANINGS_READY`; ключ `words-ex:meanings` и старые значения `en`/`ru` не меняются.
- Новое: `LEARNING_KEY = "words-ex:learning"` (массив кодов), `DEFAULT_LEARNING = ["en"]`, `learningOf(v)` — фильтр по каталогу, без повторов, в порядке каталога; пусто или мусор → `["en"]`. Сигнал `learningLangs` и `loadLearning(store, onChange)` по образцу `loadMeanings`. Пока загружает только панель (`sidepanel/main.tsx`): контент-скриптам он понадобится на Я2a.

### 3. Лист — `src/entrypoints/sidepanel/LanguageSheet.tsx` + `style.css`
- Названия — `langName(code, uiLang.value)` вместо `NAMES`; `SELF` для интерфейса остаётся.
- Строка «Learning»: та же `PopupButton`, но с режимом `multiple` (или рядом `MultiPopupButton` на её разметке). Кнопка `data-testid="language-learning"`, пункты — `language-learning-<код>`, у последнего отмеченного `aria-disabled`. Каждый клик сразу пишет в `extensionSettings().set(LEARNING_KEY, …)`. Список отсортирован через `sortedCodes`.
- «Meanings in» — пункты из `MEANINGS_READY`.
- `LanguageRow`: «English, German → Russian»; длинная строка обрезается многоточием через CSS.
- `.popup-list`: `max-height` (~280px) и `overflow-y: auto`.

### 4. Типы: `"en"` / `"ru" | "en"` → `LangCode`
Правило для всего шага: **значения** — поле `lang?: LangCode`, его нет — значит русский, как сейчас. Запись идёт как `...(lang !== "ru" && { lang })` вместо `lang === "en" && { lang: "en" }`. **Изучаемый** — `learning` / `learningCode`, по умолчанию `"en"`.
- `core/collection.ts`: в `WordRow` новое обязательное поле `learning: LangCode`, `lang?: LangCode`. В `NewWord` новое поле `learning`; `overlay/popup.ts` (`add`, ~стр. 596) передаёт `langOfTrackKey(ctx.trackKey) ?? "en"`.
- `core/outbox.ts`: `RemoveItem.learningCode/nativeCode: LangCode`; `removeItemOf(deck, term, native = "ru", learning = "en")`; `PackRow.lang?: LangCode`. `db/library.ts:370` передаёт `row.learning`.
- `core/known.ts`: `KnownSummary.native?: LangCode`; `knownTerms(pack, { native, learning = "en" })` фильтрует профиль по обоим кодам. Тексты ошибок собираются из `langName`, для en→ru и en→en они дословно те же, что сейчас.
- `core/known-sync.ts`: `presentTerms(pack, native, learning = "en")`, `deps.native?: () => LangCode`.
- `core/practice/time.ts`: `PracticeTime.learningCode/nativeCode: LangCode`; в `keepTime` новая зависимость `learning?: () => LangCode`, по умолчанию `"en"`.
- `core/export.ts`: `nativeCode?: LangCode`, новое `learningCode?: LangCode`; `adapters/words/wordspack-writer.ts:190` пишет `pack.learningCode ?? "en"`.
- `core/outbox-drain.ts`, `db/outbox.ts`, `db/library.ts:634`, `db/serve.ts:189`: сигнатуры и запись `lang` по правилу выше.
- **Не трогаем** (это их этапы): `translation.ts`, `subtitles.ts`, `translators/choice.ts`, `translators/chrome.ts`, `llm/translator.ts`, `web/source.ts`, `track-choice.ts`. Их `"en"` означает «значения по-английски» и остаётся верным, пока значения бывают только en/ru.

### 5. Dexie — `src/db/schema.ts`
- `db.version(12).stores({}).upgrade(tx => tx.table("words").toCollection().modify(w => { w.learning ??= "en"; }))` с комментарием «Этап Я1: изучаемый язык слова». Индекс не добавляем: фильтр по языку появится на Я7/Я8, а слов немного.
- Дневник (`peeks`) не меняем: язык берётся через `langOfTrackKey(peek.trackKey)`.

### 6. Документы
- `docs/plans/Ya1.md` — этот план (как у других этапов блока).
- DECISIONS **п. 273**: `languages.ts`, ключ `words-ex:learning`, ограничение `MEANINGS_READY`, язык дневника берётся из `trackKey`, схема v12.
- SPEC: F12 «Язык» (список с галочками, «Meanings in» пока en/ru); §5 — у `words` поле `learning` (схема v12), у `peeks` язык из `trackKey`; в «Хранилищах» — настройка изучаемых языков.
- ROADMAP: поправить «Входит» у Я1 (дневник, `MEANINGS_READY`); у Я3/Я4a — пункт «расширить `MEANINGS_READY`»; «Статус» и «Текущий этап».

## Тесты на «Готово, когда»

**«Языки отмечаются и сохраняются»**
- `tests/unit/languages.test.ts`:
  - ровно 31 код, совпадают со списком Words (список вписан в тест);
  - `langName`: `de` → German / Немецкий, `nb` → норвежский букмол, первая буква заглавная;
  - `sortedCodes("ru")` — по алфавиту;
  - `isRtl` — только `ar` и `he`; сверка с `Intl.Locale#getTextInfo`, если он есть;
  - `langOfTrackKey`: `yt:x:en.human` → en, `en-US.asr` → en, `xx.cc` → null.
- В `tests/unit/meanings.test.ts` или новом `learning.test.ts`: `learningOf` — `undefined`, `[]` и мусор → `["en"]`; повторы и неизвестные коды (`no`) убираются; порядок как в каталоге. `meaningsOf("de")` по-прежнему `ru` — существующий тест остаётся.
- **E2E «Я1: изучаемые языки отмечаются и сохраняются»** (в `youtube.spec.ts`, рядом с `chooseLanguage`):
  - отметить German и Spanish → строка «English, German, Spanish → Russian», в хранилище `words-ex:learning` = `["en","de","es"]`;
  - снять English и Spanish → у German снять нельзя (`aria-disabled`), осталось `["de"]`;
  - перезагрузить панель → отметки на месте;
  - интерфейс по-русски → «Немецкий → Русский»;
  - в «Meanings in» ровно два пункта.

**«Для английского всё как раньше»**
- Миграция (`tests/unit/db-upgrade.test.ts`, fake-indexeddb):
  - открыть Dexie с версией 11 (хранилища как в `openDb`), положить слово без `learning`, слово с `lang: "en"` и запись дневника;
  - закрыть и открыть через `openDb` → у слов `learning: "en"`, `lang` не тронут, дневник как был;
  - новое слово с `learning: "de"` миграция не переписывает.
- Модульные тесты на типы:
  - `collection.add` пишет `learning` из `NewWord`; при `ru` поля `lang` нет, при `en` — есть;
  - `deleteWord` у слова с `learning: "de"` ставит в outbox `remove` с `learningCode: "de"`;
  - `knownTerms` и `presentTerms` по умолчанию берут профиль en→ru и не берут de→ru;
  - `keepTime` без `learning` пишет `learningCode: "en"`.
- Регресс: все прежние модульные и e2e — без правок ожиданий. Исключение — места, где тип `"en" | "ru"` в хелперах тестов становится `LangCode`.

## Проверка

1. `npm run check` — зелёный (tsc + biome + vitest), число тестов записать в ROADMAP.
2. `WXT_E2E=1 npx wxt build && npx playwright test -g "Я1|язык|значения по-английски"`, затем полный `npm run e2e` (этап трогает панель и запись слов).
3. Ручной проверки у этапа нет («Проверка: авто»). Отметить в ROADMAP после зелёных прогонов.
