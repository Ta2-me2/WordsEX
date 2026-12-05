# Этап Я3. Chrome Translator на любой паре — план

> **Закрыт 05.12.2026 по решению пользователя** (без ручной проверки в Chrome с пакетами и Dia). Решения — DECISIONS п. 277. Итог — ROADMAP, «Этап Я3».

## Context
После Я2a–Я2b видео открывается на языке звука, но на неанглийской дорожке перевода нет: `PackState` `later` («German: translation will come in a later version»), попап — пометка без словаря. Встроенный переводчик Chrome жёстко зашит на `en → ru` (`CHROME_INFO`, `LANGUAGES` в `adapters/translators/chrome.ts`), его доступность проверяется один раз на вкладку. Я3 делает пару «язык дорожки → Meanings in»: немецкий ролик без ключа переводится на русский и на английский, недоступная пара честно просит ключ.

**Решения пользователя (05.12.2026):**
1. `MEANINGS_READY` в Я3 **не расширяем** — «Meanings in» остаётся English / Russian; открытие других языков значений переезжает в Я4a (там облачные промпты на любой паре, попап и «+» для них). Я3 — одна сессия.
2. Попап на неанглийской дорожке до словарей (Я6) — **перевод слова от Chrome** по паре, без «+» и объяснений.
3. Облачный провайдер с ключом + неанглийская дорожка до Я4a — **переводит Chrome** по паре, в меню видно, что облачный для этого языка — позже. Кэш облака не трогаем.
4. Размер пакета — **по уже скачанным пакетам**: для пары без английского проверяем ноги `X↔en` и `en↔Y`, называем остаток (~80 или ~160 МБ).

## Что меняем

**Пара и коды — `core/languages.ts`**
- `type LangPair = { from: LangCode; to: LangCode }`, `pairKey`.
- `chromeCode(code)`: `nb` → `no`, остальные как есть (п. 265).
- `chromeNever(pair)`: в паре `ka` или `kk` — Chrome не переводит, `availability()` не зовём.
- `MEANINGS_READY` не меняется.

**Порт — `core/ports.ts`**
- `TranslatorPack` получает пару: `availability(pair)`, `install(pair, onProgress)`, `open(pair)`, плюс `downloadMb(pair)` — сколько докачать (по ногам через английский, 80 МБ на пакет; первая библиотека 21 МБ не известна — не называем).
- `availability` различает «API нет в браузере» (`unavailable`) и «пара не поддерживается» — новое значение `unsupported` (Chrome отвечает `unavailable` при наличии глобала, или `chromeNever`).

**Chrome — `adapters/translators/chrome.ts`**
- `chromeInfo(pair)` вместо `CHROME_INFO`: `model: "${from}-${to}"`, `promptVersion: 1`. Для `en → ru` ключ кэша прежний (`…:chrome:en-ru:1`) — кэш не сбрасывается. `CHROME_INFO` оставить как `chromeInfo({from:"en",to:"ru"})` для старых тестов/подделки.
- `createChromePack()`: `Map<pairKey, Promise<Translator>>` вместо одного `ready`; `create` по `chromeCode`; «нет жеста — пробуем заново» — на пару.
- `downloadMb`: пара с `en` — 80, если не `available`; без `en` — 80 × число ног, которые не `available`.

**Подделка — `adapters/translators/fake.ts`**
- Доступность по паре: `words-ex:fake-translator-<from>-<to>` сильнее общего `words-ex:fake-translator`; ноги для размера — так же.
- Префикс перевода — `${to}: ` (для `en → ru` по-прежнему `ru: `, прежние E2E без правки).
- Ключ кэша — `chromeInfo(pair)`.

**Чужой iframe — `web/pack.ts`, `web/messages.ts`**
- В сообщении `pack` — `from`, `to`; в ответе — `mb`. `createRelayPack` и `createWebPack` пробрасывают пару; `createPackHost` держит переводчики по паре; `relayTranslator` берёт `chromeInfo(pair)`.

**Выбор переводчика — `adapters/translators/choice.ts`**
- `TranslatorChoice` несёт язык значений: `{ kind: "pack", to }`, `{ kind: "cloud", translator, confirm, to }`. Правило «Chrome + Meanings in English → нужен ключ Gemini» уходит из `chooseTranslator` в runner: теперь оно зависит от языка дорожки (`de → en` Chrome умеет).

**Runner — `core/translate-runner.ts`**
- Пара = `langOfTrackKey(wanted.trackKey)` → `choice.to`. Состояние пакета — по паре: сменилась пара (SPA-переход на другое видео, смена Meanings in) — новая проверка `availability(pair)`, ответ на прежнюю пару отбрасывается.
- `from === to` → бесплатного нет: при Chrome — `needs-key` Gemini, как сейчас `en → en`; при облачном «нет» — `noFree` по совпадению языков, а не по `info.lang === "en"`.
- `unsupported` → `needs-key` с парой: «Chrome doesn't translate Georgian → Russian — Gemini key needed in Settings».
- Облачный + дорожка не `en` → переводит Chrome по паре (`ready`, `by: "Chrome"`, `cloudLater: lang`); пакета нет — плашка «Download», как у Chrome. Пара Chrome недоступна (ka/kk) — прежний `later`.
- Запасной для облачного — пакет той же пары.
- `laterLang` и `later` остаются только для случая «облачный + Chrome не может».
- `needs-download` и `downloading` несут `pair` и `mb`.

**Тексты**
- `overlay/power.tsx`: «Translation German → Russian: Chrome language packs needed, ~160 MB» / «Перевод: немецкий → русский — нужны языковые пакеты Chrome, ~160 МБ»; прогресс — с парой; `packText` для `unsupported`-ключа и для `cloudLater`.
- `episode-status.ts`, `practice/ui/TranslateAsk.tsx`, `overlay/confirm.tsx` — то же; названия через `langName`.

**Попап — `core/word-card.ts`, `overlay/popup.ts`**
- `translateWord(pack, pair: () => LangPair | null)`.
- На неанглийской дорожке: вместо `laterCard` — `unknown` + строка от Chrome по паре (тот же `fallbacks`, общий `asked`), без «+», объяснений и словаря; Meanings in English на неанглийской дорожке — тоже строка от Chrome (`de → en`). Английская дорожка — как сейчас (en→en — «нет в словаре»).
- Подключение пары — `youtube.content.ts`, `netflix.content.ts`, `web/session.ts`: пара из `SceneContext.trackKey` и `meaningsLang`.

**Документы**
- `docs/plans/Ya3.md` — этот план.
- ROADMAP: Я3 «Входит» и «Готово, когда» уточнить (MEANINGS_READY → Я4a, попап де, облако + de), в Я4a добавить попап и «+» для новых языков значений; «Статус».
- SPEC F14 (пакет по паре, размер), F17 (строка «До Я3–Я5»), F5 (попап на неанглийской дорожке).
- DECISIONS п. 277.

## Тесты на «Готово, когда»

**Модульные**
- `languages.test.ts`: `chromeCode` (`nb` → `no`), `chromeNever` (ka, kk в любой стороне).
- `chrome-translator.test.ts`: пара уходит кодами Chrome (`nb` → `no`); переводчики разных пар — разные `create`, одной пары — один; ka/kk — `unsupported` без вызова `availability`; глобал есть, пара `unavailable` — `unsupported`, глобала нет — `unavailable`; `downloadMb`: `de → en` 80, `de → ru` 160 / 80 (одна нога скачана) / 0.
- `translation.test.ts`: ключ `chromeInfo(en→ru)` = прежний `…:chrome:en-ru:1`; `de → ru` и `de → en` — разные ключи.
- `translator-choice.test.ts`: Chrome + English — теперь `pack` с `to: "en"` (было `needs-key`); прочие случаи — те же ожидания плюс `to`.
- `translate-runner.test.ts`: немецкая дорожка + ru → Chrome `de → ru`, в кэше `…:de.human:chrome:de-ru:1`; + en → `de-en`; `en → en` — `needs-key` Gemini, как раньше; ka-дорожка → `needs-key` с парой, `availability` не спрошен; смена пары (видео en → de) — новая проверка, опоздавший ответ прежней пары не меняет статус; облачный + de → переводит Chrome, облако не зовётся; облачный + ka → `later`; `needs-download` несёт пару и МБ; запасной для облачного на en-дорожке — прежний `en → ru`.
- `web-pack.test.ts`: пара доходит до верхней страницы и обратно; переводчики хоста по парам; `mb` в ответе.
- `popup-lang.test.ts`: на немецкой дорожке — строка от переводчика по паре `de → ru`, без «+»; английская — как раньше.
- `episode-status.test.ts`: тексты с парой и размером, «Chrome не переводит … — нужен ключ», `cloudLater`.

**E2E «Я3:»** (двойники `e2ya-de` YouTube, серия 1004 Netflix, подделка пакета)
- немецкий ролик без ключа переводится на русский: плашка `ru: Was ist das?`, панель «Перевод: Chrome», в кэше `youtube:e2ya-de:de.human:chrome:de-ru:1`;
- тот же ролик, Meanings in English → `en: Was ist das?`, ключ `de-en`;
- пакет не скачан: плашка называет «German → Russian» и «~160 MB», «Download» → процент → перевод;
- недоступная пара (`words-ex:fake-translator-de-ru` = `unavailable`): «Chrome doesn't translate German → Russian — Gemini key needed», в кэше ничего;
- попап на немецкой дорожке: наведение на «Was» — строка от Chrome, «+» нет;
- ключ Gemini + немецкий ролик → переводит Chrome, в меню — облачный для German позже; облако не вызвано;
- Netflix 1004 (немецкий оригинал): переводится `de → ru`.
- Правка ожиданий прежних E2E: «Я2a: на немецкой дорожке перевод и словарь — позже» и «Я2b: немецкий оригинал → … перевод — позже» теперь ждут перевод Chrome (это и есть цель этапа); английские E2E — без правки.

**Прогон:** `npm run check` зелёный, `npm run e2e` целиком.

**Вручную (пользователь):** Chrome с настоящими пакетами — немецкий ролик (`lrrBNFqG1oI`), Meanings in Russian: плашка называет пару и размер, после скачивания перевод идёт; Meanings in English — `de → en`; Dia — то же; сайт блока Л в чужом iframe с немецкой дорожкой. Проверить, верен ли названный размер (ноги через английский — Я0a это видел по папкам профиля, но не по `availability`).

## Порядок работы
1. Пара в `languages.ts`, порт, `chrome.ts`, `fake.ts` + модульные.
2. `choice.ts` и runner + модульные.
3. Тексты в плеере, панели, Practice.
4. Попап и `translateWord`, подключение в трёх точках входа.
5. iframe-релей.
6. E2E «Я3:», правка ожиданий Я2a/Я2b, полный `npm run e2e`.
7. Документы (plans/Ya3.md, ROADMAP, SPEC, DECISIONS п. 277).

Если сессия не уложится — запасной разрез: шаги 1–4 и 6 для YouTube/Netflix — Я3-1, iframe-релей (шаг 5) с его E2E — Я3-2.
