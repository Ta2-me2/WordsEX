# Этап М4b. «Собрать аудио» → пакет с клипами и фразами в Words — план

> Для исполнителя: решения ниже приняты, свои не придумывать. Не сходится с кодом — остановиться и спросить.
> Перед кодом сохранить этот план в репозиторий как `docs/plans/M4b.md` (рядом с `docs/plans/M4.md`). Ветка — текущая `stage-m4-push`.
> Этап небольшой (одна очередь уже есть с М4a, писатель и черновик экспорта — с этапов 19–23): **одна сессия, не делим**.

## Context

М4a (DECISIONS п. 172) отправляет в Words слово сразу после «+» — пакетом из одного слова **без клипа**. Фразы-карточки («не расслышал», колода `… · на слух`) мостом пока не уходят вовсе, а клипы, собранные «Собрать аудио» (этап 23), доходят до Words только файловым экспортом. BRIDGE.md, «Когда писать»: после «Собрать аудио» — пакет с клипами тех же слов и фразами-карточками; Words дополнит пустой `exampleAudio`/`audio` у дубля (правка 1 в `WORDS-APP-CHANGES.md`: `exampleAudio` — если пусто и пример совпадает, `audio` — если пусто). Итог этапа: собрал аудио — у слов серии в Words появился голос, фразы-карточки лежат в `Сериал › SxxEyy · на слух` со звуком, статус фраз в панели «в Words».

Контракт моста **не меняется**: тот же `push`, тот же писатель `.wordspack`. Поддельный посредник менять не нужно.

## Решения (записать в DECISIONS п. 173 «Этап М4b»)

1. **Когда.** В конце каждого сбора (`onCollect` в фоне, и из кнопки панели, и из горячей клавиши) — после закрытия кольца, даже если сбор остановлен или упал на середине: клипы, что успели лечь в БД, уходят. Сбор не стартовал (нет видео, нет права, offscreen не открылся, план пуст) — пакета нет.
2. **Через ту же очередь `outbox`**, новая запись `kind: "pack"`. Встаёт в конец: слова этой серии, чьи `add` ещё ждут, уйдут раньше — пакет со звуком всегда приходит в Words после пакета самого слова. Неготовый `add` в голове держит и `pack` (правило М4a не меняется).
3. **Что записывается в очередь (при постановке):**
   - `wordIds` — слова из плана этого сбора (`lines[].wordIds`), у которых теперь есть `audioKey`. `sentDeck` при постановке **не** проверяется (слово могло ещё ждать своего `add`).
   - `peekKeys` — фразы-карточки серии (`phraseCards(peeks, words)`: отмечены, без слова в той же реплике), у которых нет `sentDeck` (ещё не в Words) — **с клипом или без** (клип мог не записаться: фраза всё равно уходит, звук Words дополнит следующим сбором); плюс фразы из плана этого сбора, получившие `audioKey`, даже если они уже в Words (Words дополнит пустой `audio`).
   - Оба списка пусты — запись не ставится.
4. **Что уходит (при разборе очереди, по свежей БД):**
   - слова из `wordIds`, которые ещё существуют, у которых есть `sentDeck`, `sentTerm` и `audioKey`. Слово без `sentDeck` (сохранено до моста, или его `add` выброшен постоянной ошибкой) мостом не досылается — как решение 12 М4a. **`term` в пакете = `sentTerm`**: Words ищет дубль по написанию, а в Words лежит именно оно;
   - фразы из `peekKeys`, которые всё ещё фразы-карточки (отмечены, в их реплике не появилось слово);
   - клипы по `audioKey` этих слов и фраз; перевод фразы — `peekTranslation`, как у файлового экспорта.
   - Не осталось ни слов, ни фраз, или видео нет — запись выбрасывается без `push`.
5. **Статус фраз.** После удачного `push` у ушедших фраз `exportedAt = сейчас` и `sentDeck = <полное имя колоды «· на слух»>`; панель «Дневник» показывает «в Words» (тот же `wordStatus`). У слов ничего не меняется (у них уже `exportedAt` и `sentDeck` с М4a). Файловый «Экспорт в Words» такие фразы больше не берёт (у них `exportedAt`).
6. **Ошибки — как у `add` М4a:** `bad-request`, `too-big`, `version` — запись выбрасывается с `console.warn`; остальные — проход останавливается, запись ждёт следующего повода. `pack` не пишет ничего до `push` (нет `begin`), поэтому `retry` для него ничего не делает. Повтор после «пакет мог дойти» безвреден: тот же пакет дважды ничего не добавляет (свойство импорта Words).
7. **Панель обновляется сама**: после каждой удачной отправки из очереди (любой `kind`) фон зовёт `wordsChanged()` и `peeksChanged()`.
8. **Не входит:** фразы без «Собрать аудио» мостом не уходят (только файлом); фразы, у которых уже были клипы до моста и нет новых фраз в плане, — кнопка сбора неактивна («У всех фраз есть звук»), они уходят только файлом; `remove` для фраз нет (контракт); никакого нового UI в блоке «Собрать аудио».

## Файлы

### 1. `src/core/outbox.ts`
- В `OutboxRow` третий вариант:
  ```ts
  | {
  		seq?: number;
  		kind: "pack";
  		videoKey: string;
  		/** Слова с клипом этого сбора; уйдут только те, что уже в Words (`sentDeck`). */
  		wordIds: string[];
  		/** Фразы-карточки, ещё не ушедшие, и получившие клип этим сбором. */
  		peekKeys: string[];
    }
  ```
- `deckFullName(video: VideoMeta, hear = false)`: `deckPath(video, hear)`, остальное как есть. Существующие вызовы не менять.
- Экспорт типов-помощников: `export type AddRow = Extract<OutboxRow, { kind: "add" }>; export type PackRow = Extract<OutboxRow, { kind: "pack" }>;` В `db/outbox.ts` локальный `type AddRow` заменить импортом.

### 2. `src/core/diary.ts`
`PeekRow` += `/** Полное имя колоды «· на слух», куда фраза ушла мостом (М4b). */ sentDeck?: string;` — без индекса, новой версии схемы **не нужно** (Dexie хранит неиндексированные поля как есть; индексы `outbox` не меняются, у `pack` нет `wordId` — Dexie просто не кладёт её в индекс).

### 3. `src/db/library.ts` — вынести сборку черновика
Из `collectExport` вынести всё после `pickExport` в
```ts
/** Черновик пакета по готовому отбору: переводы фраз и клипы по `audioKey`. */
export async function draftOf(db: WordsDb, video: VideoRow, words: WordRow[], peeks: PeekRow[]): Promise<ExportDraft>
```
`collectExport` = `getVideo` → `pickExport` → `draftOf(db, video, pick.words, pick.peeks)`. Поведение не меняется (покрыто тестами экспорта).

### 4. `src/db/outbox.ts`
```ts
export async function enqueuePack(db: WordsDb, videoKey: string, lines: readonly AudioLine[]): Promise<boolean>
export async function packDraft(db: WordsDb, row: PackRow): Promise<ExportDraft | null>
```
- `enqueuePack` (решение 3): `words = await wordsOf(db, videoKey)`, `peeks = await peeksOf(db, videoKey)`; `plannedWords = new Set(lines.flatMap(l => l.wordIds))`, `plannedPeeks = new Set(lines.flatMap(l => l.peekKeys))`;
  `wordIds = words.filter(w => plannedWords.has(w.id) && w.audioKey).map(w => w.id)`;
  `peekKeys = phraseCards(peeks, words).filter(p => !p.sentDeck || (plannedPeeks.has(p.key) && p.audioKey)).map(p => p.key)`;
  оба пусты → `false`; иначе `db.outbox.add({ kind: "pack", videoKey, wordIds, peekKeys })` → `true`.
- `packDraft` (решение 4): `video = await getVideo(db, row.videoKey)`, нет → `null`. `all = await wordsOf(db, row.videoKey)`;
  `words = all.filter(w => row.wordIds.includes(w.id) && w.sentDeck && w.sentTerm && w.audioKey).map(w => ({ ...w, term: w.sentTerm as string }))`;
  `peeks = phraseCards(await peeksOf(db, row.videoKey), all).filter(p => row.peekKeys.includes(p.key))` (карточки — по **всем** словам серии, не по отобранным);
  оба пусты → `null`; иначе `draftOf(db, video, words, peeks)`.
- `finishTask(db, row, at, phrases?: { peekKeys: string[]; deck: string })`: транзакция расширить на `db.peeks`; ветка `add` — как была; ветка `pack` — `if (phrases?.peekKeys.length) await db.peeks.where("key").anyOf(phrases.peekKeys).modify({ exportedAt: at, sentDeck: phrases.deck })`. Запись очереди удаляется для любого `kind`, как сейчас.
- `beginTask`, `retryTask`, `markReady`, `nextDue`, `enqueueAdd`, `dropTask` — без изменений (проверить, что `retryTask` для не-`add` выходит сразу — да, `if (row.kind !== "add") return`).
- `deleteWord` в `library.ts` не трогает `pack` (фильтр `kind === "add"`, а у `pack` нет `wordId`) — не менять.

### 5. `src/core/outbox-drain.ts`
- `OutboxStore` += `packDraft(row: PackRow): Promise<ExportDraft | null>`; `finish(row, at, phrases?: { peekKeys: string[]; deck: string })`.
- В цикле ветки по `row.kind` явно: `if (row.kind === "add") {…как было…} else if (row.kind === "pack") {…} else res = await out.remove([row.item]);`. Перед `try` объявить `let phrases: { peekKeys: string[]; deck: string } | undefined;`.
- Ветка `pack`: `draft = await store.packDraft(row)`; нет → `await store.drop(row); continue;`. `file = sink.write({ video: draft.video, words: draft.words, phrases: draft.phrases, clips: new Map(Object.entries(draft.clips)) })`; `phrases = { peekKeys: draft.peekKeys, deck: deckFullName(draft.video, true) }`; `res = await out.push(file.name, file.bytes)`.
- `ok` → `await store.finish(row, now(), phrases)`. Остальное (исключение до отправки, постоянные и прочие коды) — без изменений: оно уже общее для любого `kind`.

### 6. `src/adapters/words/bridge-push.ts`
- `store.packDraft: (row) => packDraft(db, row)`; `finish: async (row, at, phrases) => { await finishTask(db, row, at, phrases); await Promise.all([wordsChanged(), peeksChanged()]); }` (импорт из `../../db/serve`, как в `collect-background.ts`).

### 7. `src/adapters/audio/collect-background.ts`
- `serveAudioCollect(db: WordsDb, afterCollect?: () => void)`: сохранить в модульную переменную рядом с `dbRef` (`let afterCollectRef: (() => void) | undefined`).
- В `onCollect`, в `finally` **после** `await ringClose()`:
  ```ts
  try {
  	if (await enqueuePack(openDbRef(), videoKey, lines)) afterCollectRef?.();
  } catch (error) {
  	console.warn("[Words EX] пакет сбора не встал в очередь", error);
  }
  ```
  Ранние `return` до этого `try/finally` (нет видео, пустой план, `refuse`) пакета не ставят — так и задумано (решение 1).
- `src/entrypoints/background.ts`: `serveAudioCollect(db, drain);` (`drain` уже объявлен выше).

### 8. Панель
Менять нечего: `Peeks.tsx` показывает `wordStatus(row)` при `exportedAt`, с `sentDeck` будет «в Words». Тип `wordStatus` (`Pick<WordRow, "exportedAt" | "sentDeck">`) подходит `PeekRow` после шага 2 — проверить `tsc`.

### 9. Документы
- SPEC: в F7/F8 (рядом со строкой про мост М4a, ~строка 210, и в F9) — после «Собрать аудио» клипы слов и фразы-карточки уходят в Words сами, статус фраз «в Words»; фразы без сбора — только файлом.
- BRIDGE.md, «Когда писать», пункт М4b: дописать «в конце каждого сбора; слова — только уже ушедшие мостом, с тем же написанием (`sentTerm`); фразы — ещё не ушедшие и получившие клип». Контракт не меняется — запись в DECISIONS Words не нужна.
- DECISIONS п. 173 (решения 1–8 кратко). ROADMAP: М4b «Сделано (авто)», чек-лист ручной проверки ниже, «Текущий этап» → М5 только после подтверждения пользователя; строку статуса блока М4 обновить.

## Тесты

### Модульные
- `tests/unit/outbox.test.ts` (fake-indexeddb, как сейчас; слова — через `addWord`/`db.words.put`, фразы — `db.peeks.put`, видео — `openVideo`):
  - `deckFullName(video, true)` — серия: `Severance › S01E03 · на слух` (суффикс брать из `HEAR_SUFFIX` / `deckPath(video, true)`), YouTube: `Канал › Название · на слух`.
  - `enqueuePack`: слово из плана с `audioKey` попадает, без `audioKey` — нет, слово не из плана — нет; слово без `sentDeck` попадает (проверка при разборе); фраза-карточка без `sentDeck` попадает и без клипа; фраза с `sentDeck` — только если в плане и с `audioKey`; снятая галочка (`selected: false`) — нет; реплика, где есть слово, — не фраза; всё пусто → `false` и очереди нет; запись встаёт после ранее поставленного `add`.
  - `packDraft`: слово без `sentDeck` — не уходит; `term` в черновике = `sentTerm`, даже если `term` другой; удалённое слово — нет; фраза, в реплике которой потом сохранили слово, — нет; клипы по `audioKey` в `draft.clips`; нет видео → `null`; ничего не осталось → `null`; перевод фразы из `translations` (одна запись перевода с `byCue`).
  - `finishTask` для `pack`: фразам из `phrases.peekKeys` — `exportedAt` и `sentDeck`, другим фразам — нет, у слов ничего не меняется, запись очереди удалена.
  - `nextDue` отдаёт `pack` сразу (у него нет `readyAt`), но не обходит неготовый `add` перед ним.
  - `deleteWord` не трогает `pack` в очереди.
- `tests/unit/outbox-drain.test.ts` (подделки дополнить `packDraft`; `finish` записывает третий аргумент):
  - `pack` → `packDraft`, `sink.write` с клипами из `draft.clips` (как `Map`), словами и фразами черновика; `push` с именем и байтами файла; `finish(row, now, { peekKeys, deck: "Канал › Видео · на слух" })`; `begin` **не** вызывается.
  - `packDraft` вернул `null` — `drop`, `push` нет, разбор идёт дальше.
  - `no-host` на `pack` — проход стоит, `stopped: "no-host"`, `drop` нет.
  - `bad-request` на `pack` — `drop`, следующая запись уходит.
  - порядок `add`, `pack`, `remove` — `push`, `push`, `remove` в этом порядке.
- `tests/unit/library.test.ts` / тесты экспорта — существующие зелёные после выноса `draftOf` (новых не нужно).
- `tests/unit/collection.test.ts`: `wordStatus` для объекта фразы `{ exportedAt: 1, sentDeck: "x" }` → «в Words».

### E2E (`tests/e2e/youtube.spec.ts`, блок «запись в Words», поддельный посредник)
Подготовка:
- `tests/e2e/helpers.ts`, `withBridge`: в `options` добавить `args?: string[]` и передать в `withExtension(dir, run, profile, options.args ?? [])` — сбору нужен `AUTOPLAY`.
- Рядом с `packOf` — `packFiles(dataDir, name)`: `unzipSync` целиком → `{ manifest, files }`, у `manifest.entries` поля `term`, `deckID`, `kind?`, `exampleAudio?: { file: string }`, `audio?: { file: string }`.
- `test.setTimeout(90_000)` у обоих тестов.

1. **«запись в Words: «Собрать аудио» — второй пакет с клипом слова и фразой-карточкой, фраза «в Words»»**: `withBridge(BUILD_DIR, …, { snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z"), args: AUTOPLAY })`; `openSavedWithClaude(context, id)`; `saveRanAndPeekNext(page)`; `poll(inboxFiles)` → 1; `useTone(context)`; `openEpisodePanel(context, id, "youtube:e2s")`; `collectButton(panel).click()`; `page.bringToFront()`; `poll(readAudio)` → 2; `poll(inboxFiles)` → 2, оба `.wordspack`, второй по сортировке — новый. Во втором пакете: запись слова с `term` = `sentTerm` из БД и `exampleAudio.file` в `Media/`; запись `kind: "phrase"` с `audio.file`; колода `… · на слух` есть в `decks`; размеры двух файлов `Media/` = размеры клипов из `readAudio`. В БД у фразы-карточки (`readPeeks`, `cueId` ≠ `cueId` слова) `sentDeck` = `deckFullName(video, true)` и `exportedAt > 0`. В панели (`panel.bringToFront()`) у этой фразы `peek-status` = «в Words» (без перезагрузки панели).
2. **«запись в Words: моста нет — пакет сбора ждёт за словом, мост появился — оба ушли по порядку»**: `install: false`, `args: AUTOPLAY`; то же до сбора; `poll(readAudio)` → 2; `inboxFiles` пуст; `bridge.install()`; `returnToTab(page)`; `poll(inboxFiles)` → 2; первый пакет — одно слово без `exampleAudio`, второй — слово с `exampleAudio` и фраза.

Существующие E2E не менять. Тест «собрать аудио: 5 фраз…» идёт без моста (`withExtension`) — пакет встанет в очередь и останется, это нормально.

### Проверка
`npm run check` зелёный; `WXT_E2E=1 npx wxt build && npx playwright test -g "запись в Words|собрать аудио|экспорт"`; затем полный `npm run e2e` (падения старых тестов YouTube под нагрузкой перепроверить по одному, как в М4a). После E2E перезапустить `npm run dev` (E2E перезаписывает папку dev-сборки).

## Ручная проверка (пользователь; записать в ROADMAP под М4b; этап не отмечать до подтверждения)
Chrome `npm run dev`, Words собран с Мост 3b, «Connect Browser» нажат, `Inbox` пуст.
1. YouTube: отметить 2 слова «+» и 2 фразы ←, дождаться «в Words» у слов. «Собрать аудио» (Alt+Shift+A на странице). В Words: у слов в колоде `Канал › Название` играет голос примера; фразы — в `Канал › Название · на слух`, со звуком и переводом. В панели «Дневник» у фраз «в Words».
2. То же на Netflix: колоды `Сериал › SxxEyy` и `Сериал › SxxEyy · на слух`, голос актёра.
3. Повторить «Собрать аудио» после новой фразы: в Words добавилась только новая фраза, старые записи не задвоились.
4. Закрыть Words, собрать аудио, открыть Words — клипы и фразы на месте.
5. `Disconnect` в Words, собрать аудио: фразы остаются без «в Words»; «Connect Browser», вернуться на вкладку — ушли.
