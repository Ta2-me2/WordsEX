# Этап Л4c. Перевод без ключа (Chrome Translator) в чужом iframe — план

> Для исполнителя: решения ниже приняты, свои не придумывать. Не сходится с кодом — остановиться и спросить.
> Этап небольшой: **одна сессия, не делим**. Ветка — текущая. Ничего не коммитить без просьбы пользователя.
> Рабочее дерево содержит чужие незакоммиченные правки (`core/llm/*`, `translate-runner.ts` и др.) — их не трогать.

## Context

Живая проверка Л4 (26.11.2026, Dia): на newdeaf (Alloha), kinogo (embf) и dexterfan (video.js) перевод Gemini идёт, а Chrome Translator пишет «Translation isn't available in this browser». Причина: плеер — iframe другого домена, а политика `translator` по умолчанию `self` — встроенный переводчик есть только у страницы верхнего уровня и iframe её домена. Сайты не дают плееру `allow="translator"`. Наш код (оверлей, ядро, переводчик) живёт в кадре плеера (DECISIONS п. 204), поэтому `Translator.availability()` там отказывает (`src/adapters/translators/chrome.ts:76`).

Итог этапа: в чужом iframe перевод без ключа идёт через **верхнюю страницу той же вкладки** — там переводчик разрешён; языковой пакет скачивается кнопкой «Download» в плеере, как раньше.

## Шаг 0 — проверка пользователем (1 минута, до кода)

В Dia (и в Chrome, если есть) на kinogo, «Мачо и ботан», «Плеер 1», при включённом Words EX. DevTools → Console:
1. Контекст `top`: `await Translator.availability({sourceLanguage: "en", targetLanguage: "ru"})` → ждём `"available"` или `"downloadable"`.
2. Контекст кадра плеера (список контекстов в Console, `api.embf.net`): та же строка → ждём ошибку или `Translator is not defined`.

Если в п. 1 тоже отказ — **остановиться**: план не подходит (тогда — offscreen-документ, отдельный план). Результат записать в «Итоги спайков».

## Решения (записать в DECISIONS п. 225 «Этап Л4c»)

1. **Где переводим.** Кадр плеера сначала пробует свой переводчик Chrome. Ответ `unavailable`, и кадр — не верхняя страница → дальше всё идёт через верхнюю страницу вкладки (`frameId 0`) сообщениями через фон. Верхняя страница уже несёт скрипт `web` на включённом сайте (п. 215). Offscreen не берём: он один на расширение, занят записью звука (`USER_MEDIA`), и у него нет жеста пользователя для скачивания пакета.
2. **Жест для скачивания.** Клик по «Download» в плашке плеера активирует и все родительские кадры (User Activation v2 в Chrome), поэтому верхняя страница может звать `Translator.create()` по этому клику, если вызов дойдёт до неё за доли секунды. `install` у верхней страницы зовётся первой строкой обработчика сообщения, без `await` до него. Не сработает вживую — отдельная правка (кнопка скачивания в боковой панели); в этом этапе не делаем.
3. **Ядро не меняется.** Всё — новый `TranslatorPack` для кадра «любого сайта» (порт из `core/ports.ts`): runner, плашка «Download», процент и попап слова (`translateWord(pack)`) работают как есть.
4. **Ключ кэша тот же** — `CHROME_INFO` (`chrome:en-ru:1`): перевод через верхнюю страницу и прямой — одна запись.
5. **Отмена.** Пачку, отправленную в верхнюю страницу, отменить нельзя; ответ, пришедший после отмены, кадр выбрасывает.
6. **YouTube и Netflix не трогаем.**

## Файлы

### 1. `src/adapters/platforms/web/messages.ts`
В `WebMessage` добавить:
```ts
	// кадр → фон → верхняя страница (Л4c): переводчик Chrome верхней страницы
	| {
			op: "pack";
			call: "availability" | "open" | "install" | "translate";
			/** Только у `translate`: строки по одной, без `\n`. */
			lines?: string[];
			/** Ставит фон: кадр, приславший запрос (ему — ход скачивания). */
			requester?: number;
	  }
	// верхняя страница → фон → кадр-заказчик: ход скачивания пакета 0…1
	| { op: "pack-progress"; to: number; loaded: number }
```
И тип ответа:
```ts
/** Ответ верхней страницы на `pack`. */
export type PackAnswer =
	| { ok: true; availability?: PackAvailability; lines?: string[] }
	| { ok: false; error: string };
```
(`PackAvailability` — `import type` из `../../../core/ports`.)

### 2. Новый `src/adapters/platforms/web/pack.ts` — без `#imports` (его тестирует vitest)

```ts
import type { Cue } from "../../../core/cues";
import type { PackAvailability, Translator, TranslatorPack } from "../../../core/ports";
import { CHROME_INFO } from "../../translators/chrome";
import type { PackAnswer, WebMessage } from "./messages";

type PackCall = Omit<Extract<WebMessage, { op: "pack" }>, "channel" | "requester">;
export type SendPack = (call: PackCall) => Promise<PackAnswer | undefined>;
```

- `createRelayPack(send: SendPack): TranslatorPack & { progress(loaded: number): void }` — переводчик верхней страницы:
  - `availability()`: `send({ op: "pack", call: "availability" })`; ответ `ok` с `availability` — его, иначе `"unavailable"`.
  - `open()`: `send({ op: "pack", call: "open" })`; не `ok` → `throw new Error(answer?.error ?? "верхняя страница не ответила")`; иначе вернуть `relayTranslator(send)`.
  - `install(onProgress)`: запомнить `onProgress` в замыкании (`progress()` его зовёт); `send({ op: "pack", call: "install" })` — **синхронно, без `await` до вызова**; не `ok` → исключение; иначе `relayTranslator(send)`; в `finally` забыть `onProgress`.
  - `progress(loaded)`: позвать запомненный `onProgress`, если он есть.
- `relayTranslator(send): Translator` (не экспортировать): `info: CHROME_INFO`; `translateBatch(cues, signal)`:
  - `lines = cues.flatMap((c) => c.text.split("\n"))`, `counts = cues.map((c) => c.text.split("\n").length)`;
  - `answer = await send({ op: "pack", call: "translate", lines })`;
  - `signal?.aborted` → `throw signal.reason`;
  - не `ok` или `answer.lines?.length !== lines.length` → `throw new Error("перевод верхней страницы не пришёл")`;
  - собрать обратно: для каждой реплики взять `counts[i]` строк подряд, `join("\n")` → `{ id: cue.id, ru }`; вернуть `{ items }`.
- `createWebPack(deps: { local: TranslatorPack; relay: TranslatorPack; top: boolean }): TranslatorPack` — выбор пути:
  - `let chosen = deps.local;`
  - `availability()`: `const own = await deps.local.availability()`; если `own !== "unavailable" || deps.top` → `chosen = local`, вернуть `own`; иначе `chosen = relay`, вернуть `await deps.relay.availability()`.
  - `install(onProgress)` → `chosen.install(onProgress)` (синхронно); `open()` → `chosen.open()`.
- `createPackHost(pack: TranslatorPack, sendProgress: (to: number, loaded: number) => void)` — сторона верхней страницы, возвращает `handle(req: Extract<WebMessage, { op: "pack" }>): Promise<PackAnswer>`:
  - держит `let translator: Promise<Translator> | null = null`;
  - `availability` → `{ ok: true, availability: await pack.availability() }`;
  - `open` → `translator ??= pack.open()`; `await translator`; `{ ok: true }`;
  - `install` → **первой строкой** `const started = pack.install((loaded) => sendProgress(req.requester ?? 0, loaded))`; `translator = started`; `await started`; `{ ok: true }`;
  - `translate` → `translator ??= pack.open()`; `const t = await translator`; `const { items } = await t.translateBatch((req.lines ?? []).map((text, i) => ({ id: String(i), startMs: 0, endMs: 0, text })))`; вернуть `{ ok: true, lines: (req.lines ?? []).map((_, i) => items.find((x) => x.id === String(i))?.ru ?? "") }`;
  - любое исключение → `{ ok: false, error: String(error) }`; у `open`/`install`/`translate` при ошибке ещё `translator = null` (следующий вызов пробует заново).

### 3. Фон — `src/adapters/platforms/web/background.ts`, `handle`
- `case "pack"`: `tabId = sender.tab?.id`, `frameId = sender.frameId`; нет — `return { ok: false, error: "no-tab" }`. Переслать в верхнюю страницу:
  `return browser.tabs.sendMessage(tabId, { ...req, requester: frameId }, { frameId: 0 }).catch((error) => ({ ok: false, error: String(error) }))`.
- `case "pack-progress"`: `tabId = sender.tab?.id`; есть — `browser.tabs.sendMessage(tabId, { channel: WEB, op: "pack-progress", to: req.to, loaded: req.loaded }, { frameId: req.to }).catch(() => undefined)`; `return`.
- Фильтр в `onMessage`: `pack-progress`, пришедший **от кадра верхней страницы**, обрабатывается; ничего больше менять не нужно (`tabs.sendMessage` в фон не приходит).

### 4. Кадр — `src/adapters/platforms/web/frame.ts`
- В `boot()` после проверки `hello.enabled`, только если `window === window.top`: `const host = createPackHost(createTranslatorPack(), (to, loaded) => void send({ op: "pack-progress", to, loaded }))` (`createTranslatorPack` из `../../translators/pack` — в сборке E2E это подделка).
- В `runtime.onMessage` (сигнатура уже `(msg, _sender, sendResponse)`):
  - `m.op === "pack"` и есть `host` → `host.handle(m).then(sendResponse); return true;` — **без `await` до `host.handle`**: внутри `install` зовётся сразу, жест ещё жив;
  - `m.op === "pack-progress"` → `session?.packProgress(m.loaded)`.

### 5. Сессия кадра — `src/adapters/platforms/web/session.ts`
- Вместо `const pack = createTranslatorPack();`:
  ```ts
  const relay = createRelayPack((call) =>
  	browser.runtime
  		.sendMessage({ channel: WEB, ...call })
  		.catch(() => undefined) as Promise<PackAnswer | undefined>,
  );
  // Плеер в чужом iframe: переводчик Chrome там запрещён политикой `translator` — переводит
  // верхняя страница вкладки (Л4c, DECISIONS п. 225).
  const pack = createWebPack({
  	local: createTranslatorPack(),
  	relay,
  	top: window === window.top,
  });
  ```
- В `WebSession` добавить `packProgress(loaded: number): void` → `relay.progress(loaded)`.
- Обновить комментарий шапки.

## Тесты

### Модульные — новый `tests/unit/web-pack.test.ts`
Подделки `TranslatorPack` и `send` — `vi.fn`.
- `createWebPack`: свой `available` → `open` идёт к `local`, `relay` не спрашивается; свой `unavailable`, `top: false` → availability и `open` у `relay`; свой `unavailable`, `top: true` → остаётся `local` и `unavailable`; `install` после выбора `relay` зовёт `relay.install` синхронно (в тесте: `install` вызван до первого `await` — проверить `expect(relay.install).toHaveBeenCalled()` сразу после вызова `pack.install(...)` без `await`).
- `createRelayPack`: `availability` без ответа → `unavailable`; `translateBatch` двух реплик (одна двухстрочная) → в `send` ушли три строки, обратно собраны `"ru1\nru2"` и `"ru3"`; ответ с другим числом строк → исключение; отменённый `signal` → исключение; `install` → `progress(0.5)` доходит до `onProgress`, после завершения — не доходит.
- `createPackHost`: `translate` без `open` — открывает сам; `install` зовёт `pack.install` до первого `await` (тот же приём); ошибка `open` → `{ ok: false }`, следующий `translate` пробует `open` снова; `sendProgress` получает `requester`.

### E2E — `tests/e2e/web.spec.ts`, раздел «Этап Л4c»
Подделка переводчика (`translators/fake.ts`) читает `localStorage` своего документа: у `player.test` и `site.test` он разный. Счётчик строк — `data-words-ex-translated` на `<html>` документа, где шёл перевод (`frameLines(frame)` уже есть).
- Двойник: путь `/s/l4c` → `FRAME_L4("vjs")`, но с первой строкой скрипта `localStorage.setItem("words-ex:fake-translator", "unavailable");` (добавить параметр `noTranslator` в `FRAME_L4` или отдельную обёртку). Маршрут `site.test` `/episode/l4c` уже подходит под `/^\/episode\/l[34]/`.
1. **«Л4c: в чужом iframe переводчика нет — переводит верхняя страница»**: `openL4(context, id, "/episode/l4c", true)` (ждёт `translated === 5`); `frameLines(page.mainFrame())` = 5, `frameLines(player)` = 0; в записи `translations` ключ `L3_TRANSLATION` (тот же `chrome:en-ru:1`); пауза на 6000 мс, клик по видео, ← и ↑ → `getByTestId("translation")` в кадре = «ru: What are you doing here with them?».
2. **«Л4c: пакет скачивается кликом в плеере, качает верхняя страница»**: до `openSite` — `context.addInitScript`, который на `site.test` ставит `localStorage["words-ex:fake-translator"] = "downloadable"`; `openSite("/episode/l4c")`, `enableSite`; в кадре видна `getByTestId("download")`; клик `getByTestId("download-start")` в кадре → в кадре плашка с «Downloading» (процент), затем `waitStatus(… translated === 5)`; `frameLines(page.mainFrame())` = 5.
3. Прежние тесты Л3/Л4 не меняются: у `player.test` переводчик `available` — переводит сам кадр (`frameLines(player)` = 5 в «Л3: повторное открытие…»).

## Документы
- DECISIONS п. 225 — решения 1–6 и итог шага 0.
- SPEC F15: строка «Перевод без ключа в чужом iframe идёт через верхнюю страницу вкладки (политика `translator`)»; F14 — то же одной фразой.
- ROADMAP: этап Л4c — «Сделан (авто)», проверка вживую — пользователь; в «Итоги спайков» — результат шага 0.

## Проверка
- `npx vitest run tests/unit/web-pack.test.ts`, `npm run check`, `npm run e2e` (одиночные: `WXT_E2E=1 npx wxt build && npx playwright test -g "Л4c"`).
- Вручную (пользователь, Dia и Chrome; перед этим перезапустить `npm run dev`): на newdeaf, kinogo и dexterfan в «Settings» выбран Chrome Translator — перевод появляется, ↑ показывает его; в профиле без пакета (если есть: «Translation en→ru: Chrome language pack needed») клик «Download» в плеере качает пакет. Если пакет не качается (жест не дошёл до верхней страницы) — сообщить: нужна кнопка скачивания в боковой панели.
