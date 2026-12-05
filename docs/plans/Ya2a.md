# Этап Я2a. Язык видео на YouTube и в панели — план

> **Этап закрыт 05.12.2026 по решению пользователя.** Итог — ROADMAP, «Этап Я2a»; решения — DECISIONS п. 274.
>
> **По ходу работы (05.12.2026) план поменялся в мелочах:** отдельного сообщения `lang-info` нет — язык видео приходит в тех же `captions`; строка «Язык видео» — всплывающая кнопка (`PopupButton` из листа «Language»), а не отдельный лист; сводка спайка повторяет правило, а не импортирует `speechLangOf` (Node не грузит `src/`); опрос озвучки идёт и на выключенном EX — для кнопки Practice и панели. Итог — ROADMAP, «Этап Я2a», и DECISIONS п. 274.

## Контекст
Блок Я (DECISIONS п. 262): EX учит любой из 31 языка Words. Я1 сделал каталог (`core/languages.ts`) и настройку изучаемых (`words-ex:learning`, `learningLangs`), но видео их не читает: YouTube берёт только английскую дорожку (`pickEnglish` в `youtube/tracks.ts`). Я2a учит YouTube выбирать дорожку на языке звука среди изучаемых, даёт сменить язык в панели «Серия» для одного видео и помнит выбор. Я2b (Netflix, сайты) — следующей сессией.

Решения пользователя в этой сессии (05.12.2026):
1. Делаем только Я2a.
2. На неанглийской дорожке перевод и попап-словарь **выключены с пояснением** до Я3–Я5: плохой перевод не ложится в кэш под `de.human`, немецкое слово не ищется в английском словаре.
3. Строка «Язык видео ›» предлагает **языки дорожек видео** (из 31 Words), изучаемые сверху, плюс «Авто».

## Что меняем

### 1. Общий выбор дорожки — `src/core/track-pick.ts` (новый)
Чистая функция, не знает о YouTube:
```ts
pickTrack<T>({ tracks: {lang: LangCode; kind: "human"|"asr"; ref: T}[], speech: LangCode|null,
  learning: readonly LangCode[], chosen: LangCode|null })
  → { track: T|null; lang: LangCode|null; options: LangCode[];
      reason?: "chosen" | "speech" | "guess" | "not-mine" | "no-tracks" }
```
- Порядок: язык из панели (`chosen`) → язык звука, если среди изучаемых → дорожка от людей → ASR.
- Звук известен, но не изучаемый → `not-mine`, дорожки нет (п. 262: как видео без субтитров).
- Звук неизвестен → первый изучаемый язык (порядок каталога), у которого есть дорожка, `reason: "guess"`. При `learning = ["en"]` это ровно прежний `pickEnglish` — английские ролики как раньше.
- `options`: языки дорожек из 31 Words, изучаемые сверху.
- Код дорожки → `LangCode`: базовый код + псевдонимы `iw→he`, `in→id`, `no→nb` (как `baseLang` в `tools/lang-spike/youtube-summary.ts`; перенести в `languages.ts` как `langOfCode` и брать оттуда и в сводке спайка).

### 2. Язык звука YouTube — `src/adapters/platforms/youtube/audio.ts` (новый)
- `speechLangOf(response, playing)`: несколько озвучек (`streamingData.adaptiveFormats[].audioTrack`) → та, что играет (`getAudioTrack()`), до запуска (`und`) — с `audioIsDefault`; одна озвучка → язык единственной ASR; иначе `null` (п. 263, 264).
- `playingAudioLang(track)`: поля `getAudioTrack()` минифицированы (`Yb: {id: "en-US.10", isAutoDubbed}`) — ищем вложенный объект со строкой `id` вида `xx-YY.N`; запасной путь — `lang` в base64 после `;` в верхнем `id`. Не нашли — `null`.
- `originalLangOf(response)`: озвучка «… original» / суффикс `.4` — для подсказки.
- `tools/lang-spike/youtube-summary.ts` переписать под звучащую озвучку (тот же `speechLangOf`), тесты сводки поправить.

### 3. YouTube: `tracks.ts`, `captions.ts`, MAIN-скрипт
- `pickEnglish` → `pickYoutubeTrack(response, playing, prefs)` поверх `pickTrack` (+ эфир → нет дорожки). `youtubeTrackId` без изменений (`de.human`, `de.asr`).
- `captionsOf` получает `prefs`; `kind` — по новому выбору; `speechLang` — язык звука; новое поле `lang` (язык выбранной дорожки).
- Настройки в MAIN: контент-скрипт шлёт по мосту `{type: "langs", learning, chosen}` (`learningLangs` + выбор видео); MAIN хранит, `captions-ask`/`load()` берут их; пришли новые — пересчитать `captions` и, если включено, `load()` заново.
- Смена озвучки посреди видео: пока EX включён, MAIN раз в 1 с читает `getAudioTrack()`; язык сменился → `load()` заново (поколение `generation` уже отменяет старую загрузку).
- MAIN сообщает о языке: `{type: "lang-info", videoId, lang, options, reason, original?}` — с каждым `load()` и `captions`.

### 4. Выбор для видео — память и панель
- `src/adapters/platforms/video-langs.ts` (новый, без `#imports`, как `web/pins.ts`): `words-ex:video-langs` в `storage.local`, `Record<videoKey, {lang, at}>`, «Авто» = удаление, предел 300 старейших (логика как `putPin`).
- `youtube.content.ts`: `loadLearning` + чтение выбора по `videoKey("youtube", id)`; `onSettingsChange([LEARNING_KEY, VIDEO_LANGS_KEY])` → новое сообщение `langs` в MAIN.
- `EpisodeStatus` (`core/episode-status.ts`) — новое поле `lang?: {videoKey, current, options, auto, original?}` из `lang-info`; `watchEpisode` его шлёт.
- `sidepanel/Episode.tsx`: строка «Язык видео › German (авто)», лист в духе `LanguageSheet.tsx` (переиспользовать его разметку/стили): «Авто» + `options`; клик пишет в `video-langs`. Видна, когда есть `status.lang` (и без дорожки — именно тогда она и нужна).

### 5. Тексты и подсказки
- `missingText`: `none` с `reason: "not-mine"`/нет дорожек на изучаемых → «нет субтитров на ваших языках — выберите язык видео в панели» / «no subtitles in your languages — pick the video language in the panel»; без дорожек вообще — «субтитров нет», как было. В `Subtitles` у `none` — необязательный `reason`.
- Оригинал на изучаемом языке, а играет дубляж → строка в панели и `notice` в плеере: «Оригинал — на немецком: переключите озвучку в настройках плеера».
- `StartScreen.tsx`: подсказка о `speechLang` — только если язык звука ≠ языку дорожки (раньше: ≠ en).

### 6. Неанглийская дорожка до Я3–Я5 (решение 2)
- `translate-runner.ts`: дорожка не `en` (`langOfTrackKey`) → переводчик не зовётся, новое `PackState` `{kind: "later", lang}`; `translationText` — «перевод с немецкого — в следующих версиях». Кэш не трогается.
- `overlay/popup.ts`: дорожка не `en` → без `lookupWords` и `translateWord`, карточка-заметка «словарь немецкого — в следующих версиях», без «+» (сохранение и Words для de — Я5–Я7). Practice на слух работает; подсмотров перевода нет.

## Тесты на «Готово, когда»

**Модульные** (`npm run check`):
- `tests/unit/track-pick.test.ts`: порядок выбора; `not-mine`; `guess`; `chosen` сильнее звука; `options` (изучаемые сверху, чужие коды отброшены, псевдонимы `iw`/`no`); при `learning=["en"]` — все случаи старого `tracks.test.ts` с теми же ожиданиями (порт, а не новые ожидания).
- `tests/unit/youtube-audio.test.ts` на **сокращённых ответах плеера из Я0a** (только `captionTracks` и `adaptiveFormats[].audioTrack`, без текста субтитров) → `tests/fixtures/youtube-lang/*.json`: `lrrBNFqG1oI` (de люди+ASR → de), `0kAYCBSfqAA` (автодубляж: до запуска en, играет de-DE.4 → de, оригинал de), `6C-xmYnZ_Rc` (MrBeast, 21 озвучка), `7agOsCw71b4` и Despacito (→ `null`), `AqKoKnW6QA4` (ошибка автора — берём как есть). `playingAudioLang` — на настоящем объекте `getAudioTrack()` из спайка и на варианте без `Yb` (base64).
- `youtube-captions.test.ts`: `kind`/`lang`/`speechLang` с `prefs`; прежние кейсы при `["en"]` без изменения ожиданий.
- `video-langs.test.ts`: запись, «Авто» удаляет, предел 300.
- `episode-status.test.ts`: тексты `not-mine`, `later`, подсказка оригинала, en/ru.
- `translate-runner`: на `de.human` переводчик не вызван, состояние `later`, в кэш ничего.
- Тест сводки спайка — под новую логику.

**E2E** `tests/e2e/youtube.spec.ts`, группа «Я2a:» (двойник `tests/fixtures/youtube-page.html` расширить: `adaptiveFormats`, `getAudioTrack()`, `__setAudio(lang)`, новые id; свой `tests/fixtures/e2e-cues-de.json3` с придуманными немецкими репликами; `timedtext` отдаётся по `lang=`):
1. «немецкий ролик сам открывается с немецкими субтитрами»: изучаемые `["en","de"]`, видео de люди+ASR, звук de → в оверлее немецкая реплика, в панели `de.human`, «Язык видео › German (авто)».
2. «язык меняется в панели и помнится после перезагрузки»: видео с en и de, звук неизвестен → английский; в панели German → немецкие реплики; `reload` → снова немецкие, в листе отмечен German; «Авто» → английский.
3. «смена озвучки посреди видео»: `__setAudio("de")` → дорожка de без перезагрузки.
4. «не мой язык»: изучаемые `["en"]`, звук de → «нет субтитров на ваших языках», строка языка видна; выбор German в панели → немецкие субтитры.
5. «перевод и словарь на немецкой дорожке — позже»: строка «Перевод» с пояснением, запросов к переводчику нет, попап — заметка без «+».
6. «английские ролики — как раньше»: весь прежний `youtube.spec.ts` зелёный без правки ожиданий; полный `npm run e2e`.

**Вручную (пользователь, Dia)** — Playwright субтитров YouTube не получает (п. 263): немецкий `lrrBNFqG1oI` с изучаемым de; автодубляж `0kAYCBSfqAA` (звучит en → en; переключить озвучку на оригинал → de + подсказка до этого); выбор в панели помнится после перезагрузки; английский ролик как раньше. Этап не отмечать до подтверждения.

## Порядок работы и запасной раздел
Одна сессия — реально, но если не уложимся, режем так:
- **Я2a-1:** пункты 1, 2, 3 (без опроса озвучки), 5 (тексты), 6 + модульные тесты + E2E 1, 4, 5, 6. Авто-выбор работает.
- **Я2a-2:** пункт 4 (панель и память), опрос смены озвучки, подсказка об оригинале + E2E 2, 3.

## После
- ROADMAP: «Входит»/«Готово, когда» Я2a уточнить, «Итог», «Текущий этап» → Я2b (после подтверждения ручной проверки).
- DECISIONS: п. 274 — правило выбора (`guess` при неизвестном звуке, `not-mine`), память выбора по `videoKey`, перевод/словарь на неанглийской дорожке выключены до Я3–Я5. SPEC F17/F12: строка «Язык видео».
- План — копией в `docs/plans/Ya2a.md` (как у Я1).
