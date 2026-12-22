# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Words EX — расширение Chrome (MV3) для YouTube и Netflix: смотреть сериалы на английском на слух и уносить слова в macOS-приложение Words файлом `.wordspack`. Общение и документы — по-русски.

## Документы

- [docs/SPEC.md](docs/SPEC.md) — что строим: сценарии, функции F1–F16, схема данных, критерии v1.
- [docs/ROADMAP.md](docs/ROADMAP.md) — этапы и «Статус»: какой этап текущий.
- [docs/DECISIONS.md](docs/DECISIONS.md) — технические решения с причинами.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — сборка, dev-профиль, связь с Words. `README.md` — витрина на английском для пользователей, коротко; подробности туда не писать.
- Формат `.wordspack` — по исходникам Words в `../Words` (`Exchange/WordsPackage.swift`, `Model/Entry.swift`).
- [docs/BRIDGE.md](docs/BRIDGE.md) — контракт моста с Words (блок «М» в ROADMAP). Единственная копия: Words ссылается сюда. У Words свои SPEC, ROADMAP и DECISIONS в `../Words/docs/`; код Words из этой папки не правим.

## Правила работы

- **Перед задачей:** найди её этап в ROADMAP, прочитай его («Входит», «Готово, когда») и разделы спеки из его заголовка. Одна сессия — один этап.
- **После задачи:**
  1. `npm run check` зелёный; если этап трогает расширение в браузере — ещё `npm run e2e`.
  2. В ROADMAP отметь этап в «Статусе» и сдвинь «Текущий этап». Итоги спайков — в «Итоги спайков».
  3. Новая библиотека, инструмент или соглашение — запись в DECISIONS с причиной и датой. Если решение меняет спеку — поправь и SPEC.
- Пункты «Проверка: вручную» (Netflix, звук, Words, Dia) проверяет пользователь. Этап не отмечать, пока он не подтвердил.

## Команды

```bash
npm run dev        # Chrome с расширением, HMR, постоянный профиль .chrome-profile/
npm run check      # tsc --noEmit + biome check + vitest run
npm test           # модульные тесты
npm run lint       # Biome; npm run format — с автоисправлением
npm run build      # сборка в .output/chrome-mv3
npm run zip        # zip для друзей
npm run e2e        # wxt build + Playwright
npm run dictionary # словари с нуля, ~7 мин: дамп kaikki в ~/.words-ex/cache → public/dictionary.json.gz и public/dictionaries/ (27 языков)
npm run wordspack:sample # три образца .wordspack в .output/wordspack/ (для ручной проверки в Words)
npm run wordspack:probe  # читает эталон и образцы настоящим кодом Words из ../Words (нужен Xcode, ~40 с)
npm run bridge:fake      # поддельный посредник моста для npm run dev (--remove, --words N); для E2E ставится сам
npm run i18n             # каталог строк: en.json из кода, сверка public/locales/*.json, public/_locales для манифеста (--prune — убрать лишние ключи)
npm run zip:store        # zip для Chrome Web Store без key (--with-key — первая загрузка с key.pem), с проверкой пакета; что вписывать — docs/STORE.md
npm run store:images     # плитка 440×280 и скриншоты 1280×800 из store/raw/N.png
```

- Один модульный тест: `npx vitest run tests/unit/<файл>.test.ts` или `npx vitest run -t "часть названия"`.
- Один e2e: `WXT_E2E=1 npx wxt build && npx playwright test -g "часть названия"`. Без `WXT_E2E=1` в сборке настоящий Chrome Translator, а не подделка.
- Пропали типы `#imports` — `npx wxt prepare`.
- Строки интерфейса — только `t("English text {name}", { name })` и `plural(n, "{n} line", "{n} lines")` с литералами; после правки строк — `npm run i18n` и перевод в `public/locales/<язык>.json` (DECISIONS п. 296).

## Стек

Версии точные, без `^`. Подробности и причины — в DECISIONS.

- WXT 0.21.4 поверх Vite 8.4.5, `srcDir: src`.
- TypeScript 7.0.2.
- Preact 11 + @preact/signals.
- Biome 2.6.3 — линтер и форматтер.
- Vitest 5 + `WxtVitest`; happy-dom 21 — DOM только в тестах парсеров (`// @vitest-environment happy-dom`).
- Playwright 1.64 (встроенный Chromium).
- Node 24 (`.nvmrc`), npm.
- Библиотеки фич ставятся на своём этапе, не заранее: Dexie, Valibot, `@anthropic-ai/sdk`, `@google/genai`, Mediabunny.

## Правила кода

**Точки входа**
- MAIN-world скрипты называть `*-main.content.ts` (`world: 'MAIN'`, `runAt: 'document_start'`). Файл `*.main.ts` WXT не внесёт в манифест.
- Авто-импорты WXT выключены: `defineContentScript`, `browser` и т. п. импортировать явно из `#imports`.
- JSX — Preact через `jsxImportSource` в tsconfig. Не ставить `@preact/preset-vite` и не тянуть React.

**Инструменты**
- TS 7 не работает с инструментами на классическом Compiler API: typescript-eslint, svelte-check. Не предлагать их.
- Biome не трогает Markdown (`!**/*.md`). Документы форматируются вручную, не прогонять их через форматтер.

**Архитектура**
- Источник субтитров, управление плеером, переводчик, запись звука и приёмник слов стоят за интерфейсами (`SubtitleSource`, `PlayerControl`, `Translator`, `AudioCapture`, `WordsSink`). Ядро не знает о конкретном сайте или провайдере.
- Схема Dexie растёт новыми версиями по этапам, старые версии не переписывать.

**Ограничения платформ**
- Netflix: seek и pause — только через внутренний API плеера. `video.currentTime = …` роняет плеер (M7375).
- Chrome Translator API не работает в service worker. Вызывать из документа: контент-скрипт, offscreen или панель.
- Клавиши ловить в capture-фазе на `window`. Не трогать их, если фокус в `input`, `textarea` или `contenteditable`.

**ID расширения**
- `manifest.key` = `MANIFEST_KEY` в `tools/extension-id.ts`, ID `lmnfdianmjjpnibeccgjmfamhmhgeedj`. Ключ не менять: новый ID обнулит хранилища у друзей.
- Закрытый ключ лежит в `~/.words-ex/key.pem`, в репозиторий не попадает.

**Тесты**
- E2E — только `channel: 'chromium'`: Chrome stable ≥ 137 не грузит расширения флагом.
- Netflix в Chromium не играет: нет Widevine.

## При компакте контекста

Сохраняй:
- текущий этап ROADMAP (номер и название) и что из его «Готово, когда» уже выполнено, а что нет;
- список изменённых и созданных файлов в этой сессии;
- команды тестов, которые нужно прогнать, и их последний результат (зелёный или что упало);
- ручные проверки, которые ждут подтверждения пользователя.
