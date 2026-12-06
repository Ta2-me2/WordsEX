# Этап Я4a. Облачный перевод реплик на любой паре — план

> **Я4a закрыт 06.12.2026 по решению пользователя**: Я4a-1 и Я4a-2 — без ручной проверки. Решения — DECISIONS п. 278, 279. Итог — ROADMAP, «Этап Я4a».


## Context
После Я3 немецкий ролик переводит только Chrome: облачный провайдер с ключом на неанглийской дорожке молчит. Runner вместо него берёт Chrome и показывает в меню «облачный с этого языка — в следующих версиях» (`cloudLater`, а если Chrome пару не может — `later`). Причина в промптах: PREP/BATCH/ASR/DIVIDE жёстко написаны для `en → ru` (`llm/prompt.ts`) и `en → en` (`llm/prompt-en.ts`). Ещё «Meanings in» пока предлагает только English и Russian (`MEANINGS_READY`).

Я4a даёт облачный перевод реплик на любой паре «язык дорожки → Meanings in». Перевод и значения идиом приходят на языке значений. Промпты `en → ru` и `en → en` и их кэш не меняются.

**Решения пользователя (06.12.2026):**
1. **Я4a делим на две сессии.**
   - **Я4a-1** — облачный перевод реплик на любой паре при значениях English и Russian: de → ru, es → en, ru → ru; облачный на неанглийской дорожке переводит сам.
   - **Я4a-2** — «Meanings in» открывается на все 31 язык: попап, «+», экспорт и лист для новых языков значений; критерий fr → de.
2. **До Я4b объяснение, чат и уточнение значения после «+» для новых языков значений скрыты.** В попапе — пометка «в следующих версиях». «+» сохраняет строку переводчика без уточнения от ИИ: русский ответ не попадёт под чужой профиль.
3. **Попап на неанглийской дорожке остаётся как в Я3 до Я6:** строка Chrome, без «+». Без словаря у слова нет начальной формы.

---

## Я4a-1 (эта сессия)

**Готово, когда:** с ключом переводятся de → ru и es → en; перевод и идиомы — на языке значений; `en → ru` и `en → en` — с прежними ключами кэша и прежними промптами.

### Шаблоны промптов — новый `src/core/llm/prompt-pair.ts`
- `PAIR_PROMPT_VERSION = 1` — своя версия шаблонов (п. 1 «Входит» ROADMAP).
- `prepSystem(pair)`, `batchSystem(pair)`, `asrSystem(pair)`, `divideSystem(pair)`. Языки называются по-английски через `langName(code, "en")` из `core/languages.ts`. Тексты повторяют проверенные русские промпты, «English/Russian» заменены на `${from}`/`${to}`:
  - «phrasal verbs» → «phrasal or separable verbs where the language has them»;
  - запрет «оставлять английские слова» — для языка `from`;
  - у правила «латиница только для имён» — оговорка: только если у `to` не латиница.
- **Правило про род** — только для языков значений из `GENDERED_MEANINGS` (`languages.ts`): ar, cs, el, es, fr, he, hi, hr, it, pl, pt, ro, ru, uk, th. В них от рода говорящего меняются глаголы, прилагательные и причастия; в тайском — частицы. Для остальных языков строка выпадает. `characters` в PREP запрашиваются всегда: схема та же.
- **`X → X`** — вариант «simple»: пересказ простым `${lang}` по образцу `prompt-en.ts` (уровень B1, «Never translate into another language»).
- **Схемы и разбор не меняются** (`BATCH_SCHEMA`, `ASR_SCHEMA`, `PREP_SCHEMA`, `parse.ts`). Поле `ru` несёт текст на языке значений, как уже в `prompt-en.ts`, и промпт говорит это прямо: `"ru" is the ${to} translation`. Глоссарий `{en, ru}` = «как в субтитрах / как писать на `${to}`».
- **Метки поддельного API в E2E остаются:** PREP начинается с «You prepare», ASR содержит «automatic captions». Тексты запросов — те же `batchText`, `asrBatchText`, `prepText`, `prepBlock`, `divideText` из `prompt.ts`.

### Переводчик — `src/core/llm/translator.ts`, `src/core/translation.ts`
- `TranslatorInfo`: `lang?: LangCode` (было `"en"`) и новое `from?: LangCode`. Нет `from` — английский, нет `lang` — русский: старые `info` и ключи те же.
- `isPairTemplate(info)`: `from` задан и пара не `en → ru` и не `en → en`. Тогда PREP/BATCH/ASR/DIVIDE берутся из `prompt-pair.ts`. LOOKUP, EXPLAIN, CHAT и PRACTICE пока выбираются по `lang`, как сейчас: шаблоны для них — в Я4b.
- `pairInfo(base, pair)` (новая функция в `translation.ts`):
  - `en → ru` — `base` как есть;
  - `en → en` — `{...base, lang: "en"}`, как сейчас;
  - любая другая пара — `{...base, from, lang: to, promptVersion: PAIR_PROMPT_VERSION}`.

  Ключ кэша `translationKey` не меняется. У новых пар хвост `:lang` есть всегда, даже `:ru`: `youtube:x:de.human:gemini:<модель>:1:ru`. Такой ключ не совпадёт ни с одним старым, даже если облако раньше переводило немецкую дорожку русским промптом.
- `recordLang(record)` → `LangCode`: последний сегмент ключа, если это код из 31 языка, иначе `ru`. Через него работают `translationsOf` (`db/library.ts`), экспорт и план звука.

### Выбор и runner — `adapters/translators/choice.ts`, `core/translate-runner.ts`
- В `chooseTranslator` `lang` ставится при любом `meanings !== "ru"`, а не только при `en`.
- `TranslatorChoice` облачного получает `forLang(from): Translator`. Это прокси `cloud(pairInfo(info, {from, to}))`, по одному на `info` — так уже работает `loadTranslatorChoice`. `translator` остаётся переводчиком `en → to` для слоя 2 попапа (`cloudOf`).
- В runner уходит ветка `pair.from !== "en"` и с ней состояния `later` и `cloudLater`: облачный — это `choice.forLang(pair.from)` на любой паре. Подтверждение цены (`gateFor`) спрашивает кэш по ключу пары. Запасной — Chrome той же пары, как сейчас (`packTranslator`). Пара Chrome недоступна (ka, kk) — запасного нет, строки ждут следующего прохода.
- Сменилась пара (SPA-переход, смена «Meanings in») — другой переводчик, перевод начинается заново. Механизм уже есть: `next !== translator`.
- Тексты `later`/`cloudLater` убираются из `episode-status.ts`, `overlay/power.tsx`, `translation.ts` (`TranslatorUse`) и Practice `TranslateAsk.tsx`.

### Тесты Я4a-1
**Модульные**
- `prompt-pair.test.ts`:
  - de → ru: в BATCH, ASR, PREP и DIVIDE есть «German» и «Russian», нет «English subtitles»;
  - правило рода есть у ru, fr, es и нет у de, en, ja;
  - es → en: «Spanish» и «English», без правила рода;
  - ru → ru: «simple Russian», «Never translate into another language»;
  - метки «You prepare» и «automatic captions» на месте;
  - значение идиомы — «in ${to}».
- `llm-translator.test.ts` (дополнить):
  - `info` `en → ru` и `en → en` уходит с прежними `PREP_SYSTEM` и `BATCH_SYSTEM_EN` — побайтно;
  - `from: "de"` — шаблон; ASR-пачка de — шаблон ASR; LOOKUP на `de → ru` — пока прежний.
- `translation.test.ts`:
  - `pairInfo`: en→ru — тот же объект, en→en — `lang: "en"`, de→ru — `from`, `lang: "ru"`, `promptVersion: 1`;
  - ключи: en→ru = прежний, de→ru кончается на `:1:ru`, es→en — на `:1:en`;
  - `recordLang` для `:en`, `:ru`, `:de`, без хвоста и с `@endpoint` в модели.
- `translator-choice.test.ts`: `forLang("de")` даёт `info` с `from: "de"`; один и тот же прокси на повторный вызов; `meanings: "en"` — `lang: "en"`, как раньше.
- `translate-runner.test.ts`:
  - Gemini + дорожка de + ru — переводит облачный, в кэше `…:de.human:gemini:…:1:ru`, Chrome не зовётся;
  - + en — `:1:en`;
  - es + en — то же;
  - ka + ru — облачный переводит, запасного нет;
  - отказ модели на de → запасной Chrome `de → ru`;
  - подтверждение цены на de-дорожке спрашивает по ключу пары;
  - смена пары посреди перевода — прежний job отменён, опоздавший ответ не пишется;
  - ru-дорожка + ru — облачный «simple», `noFree` при подтверждении;
  - прежние случаи на en-дорожке — без правки ожиданий;
  - тесты `cloudLater`/`later` удаляются.
- `episode-status.test.ts`, `library.test.ts` (`translationsOf` по `recordLang` для `:de`).

**E2E «Я4a:»** (двойник `e2ya-de`; новый `e2ya-es` по его образцу; `fakeGeminiApi`; `seen.systems` — системные промпты)
- «Я4a: ключ Gemini, немецкий ролик — переводит Gemini de→ru»:
  - статус «Translation: Gemini 3.5 Flash-Lite», плашка `gemini: Was ist das?`;
  - в системных промптах — «German» и «Russian»;
  - в кэше `${DE_TRACK}:gemini:<модель>:1:ru`, `prepare: 1`.

  Заменяет тест Я3 «облачный для немецкого позже».
- «Я4a: испанский ролик, Meanings in English — Gemini es→en»: промпт со «Spanish» и «English» без «simple», ключ `:1:en`.
- «Я4a: отказ модели на немецкой пачке — запасной Chrome de→ru» (`refuse: true`): строка `ru: …` с пометкой запасного.
- «Я4a: подтверждение цены на немецком ролике» (`ask: true`): вопрос, «да» → Gemini.
- Netflix 1004 (немецкий оригинал) + Gemini → `gemini: …`, ключ `:1:ru`.
- Прежние E2E с Gemini или Claude на английских роликах проходят без правки ожиданий — это и есть проверка «`en → ru` и `en → en` как раньше».

**Прогон:** `npm run check` зелёный, затем `npm run e2e` целиком.

**Вручную (пользователь, свой ключ Gemini, Dia):**
- немецкий ролик `lrrBNFqG1oI` → русский: естественный перевод, род глаголов по говорящему, значения идиом по-русски;
- испанский ролик → English: перевод и значения идиом по-английски;
- английский ролик — перевод и кэш прежние: повторное открытие делает 0 запросов.

### Порядок работы
1. `languages.ts` (`GENDERED_MEANINGS`), `prompt-pair.ts` и его тесты.
2. `TranslatorInfo`, `pairInfo`, `recordLang`, выбор промптов в `translator.ts` и тесты.
3. `choice.ts` (`forLang`), runner без `cloudLater`/`later`, тексты и тесты.
4. Двойник `e2ya-es`, E2E «Я4a:», правка Я3-теста, полный `npm run e2e`.
5. Документы:
   - `docs/plans/Ya4a.md` — этот план;
   - ROADMAP: Я4a делится на Я4a-1 и Я4a-2 («Входит», «Готово, когда»), «Статус» — только после подтверждения пользователя;
   - SPEC: F4 (ключ кэша пары), F14, F17 (строка «до Я4a–Я6»);
   - DECISIONS п. 278.

---

## Я4a-2 (06.12.2026; итог — ROADMAP, DECISIONS п. 279)

**Готово, когда:** с ключом fr → de переводится, идиомы — по-немецки. При «Meanings in» German на английском ролике попап даёт строку переводчика, «+» уносит её значением, нигде нет русского. Объяснение и чат — «в следующих версиях».

- `MEANINGS_READY` = все 31. Лист «Language» — 31 язык по названию. Подсказка под листом — общая: «Meanings in» совпал с изучаемым — «реплики пересказываются простым ${lang}, нужен ключ».
- `word-card.ts`: язык значений не en и не ru — артикль даёт пометку, остальное `unknown`. Тогда в попапе строка от Chrome (`en → de`), и русских слов словаря нет ни в карточке, ни в `generalMeanings` (`collection.ts`).
- Попап и `scene.ts`: для таких языков значений объяснение и чат — пометка «в следующих версиях». Уточнение после «+» (`scene.meaning`) не зовётся. Слово уходит в очередь со строкой переводчика.
- Экспорт: `fileSuffix` по коду (`en-de.srt`, `de.txt`), подпись «Перевод» — `langName`.
- Проверить, что язык значений доходит как есть: `outbox` (`lang`), пакет сбора (`enqueuePack` → `nativeCode`), мост (`native`), `known.ts` (текст ошибки без «ru»). Сам профиль в Words — Я7.
- Тесты:
  - модульные: `meanings-any.test.ts` — карточка, сцена «позже», попап en→de и «+», экспорт, outbox с `de`; `languages`, `meanings`, `translator-choice`;
  - E2E «Я4a-2:»: лист с 31 языком; fr → de с Gemini (двойник `e2ya-fr`); en-ролик + German: попап, «+», значение в коллекции — строка Chrome, объяснение «позже». Экспорт `en-de.srt` — модульным тестом.
- Документы: ROADMAP, SPEC F5, F11, F12, F17, DECISIONS п. 279.
