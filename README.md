# Words EX

Расширение Chrome для YouTube и Netflix. С ним сериалы на английском смотрятся на слух: непонятную фразу можно откатить и подсмотреть, а слова уходят в Words готовыми карточками.

Что строим — [docs/SPEC.md](docs/SPEC.md), порядок работ — [docs/ROADMAP.md](docs/ROADMAP.md), технические решения — [docs/DECISIONS.md](docs/DECISIONS.md).

## Слова из Words

[Words](https://github.com/Ta2-me2/Words) — приложение для macOS, в котором учатся слова. Если его нет, в «Настройках» расширения у строки Words есть кнопка «Install».

Слова, которые ты уже учишь в Words, подсвечиваются в субтитрах зелёным.

**Через Words (без файлов).** В Words открой Settings → General → «Browser» и нажми «Connect Browser» (Chrome и Dia). В панели расширения «Настройки» → «Слова из Words» появится «Связано с Words». Список обновляется сам: при открытии видео, возврате на вкладку и открытии панели. Words может быть закрыт.

**Файлом (если Words не подключён):**
1. В Words экспортируй профиль English → Russian. Сними галочки Photographs и Recordings, иначе файл огромный.
2. В боковой панели расширения: «Настройки» → «Слова из Words» → «Выбрать .wordspack».
3. «Обновить» заменяет список целиком; Words при этом не меняется.

Служебные слова (I, the, you) не подсвечиваются. Колоды «· на слух» и фразы-карточки пропускаются, как и записи длиннее 4 слов.

## Слова в Words

Слово, отмеченное «+» в видео, сразу уходит в Words, в колоду серии, если Words подключён («Connect Browser»). Отмена добавления («✓» в попапе или удаление в панели) убирает слово из Words, но только если его создало расширение и вы ещё не повторяли его в Words. Нет связи с Words — слово ждёт и уходит при следующей сверке. Без подключения остаётся «Экспорт в Words» файлом.

## Разработка

Нужны Node 24 (`nvm use` подхватит `.nvmrc`) и Chrome ≥ 138.

```bash
npm install
npx playwright install chromium   # один раз, для e2e
```

| Команда | Что делает |
|---|---|
| `npm run dev` | Открывает Chrome с расширением и пересобирает его при правках |
| `npm test` | Модульные тесты |
| `npm run lint` | Линтер и формат (Biome); `npm run format` — исправить |
| `npm run check` | Типы + линтер + модульные тесты. Должен быть зелёным в конце каждого этапа |
| `npm run build` | Сборка в `.output/chrome-mv3` |
| `npm run zip` | Zip с закреплённым ID в `.output/` |
| `npm run zip:store` | Zip для Chrome Web Store (без `key`, с проверкой пакета); поля магазина — `docs/STORE.md` |
| `npm run e2e` | Сборка и E2E-тесты в Chromium из Playwright |

**Dev-профиль.** `npm run dev` запускает Chrome с профилем в `.chrome-profile/`. Вход в Netflix и настройки YouTube сохраняются между запусками. В этом профиле один раз включите «Режим разработчика» в `chrome://extensions`: без него Chrome stable выключает распакованное расширение, и на сайтах нет ни кнопки, ни скриптов.

**Другой браузер.** Если Chrome не установлен, `npm run dev` падает с «No Chrome installations found». Тогда путь к любому Chromium передаётся через `CHROME_PATH`, например к Dia:

```bash
CHROME_PATH="/Applications/Dia.app/Contents/MacOS/Dia" npm run dev
```

Chromium из Playwright тоже подойдёт для YouTube, но Netflix в нём не играет: в нём нет Widevine.

**Загрузить сборку вручную.** `npm run build` → `chrome://extensions` → «Режим разработчика» → «Загрузить распакованное» → `.output/chrome-mv3`. ID расширения всегда `lmnfdianmjjpnibeccgjmfamhmhgeedj`, из какой бы папки оно ни было загружено: его закрепляет `manifest.key`.

**Ключ.** Закрытый ключ расширения лежит в `~/.words-ex/key.pem` и в репозиторий не попадает. Для сборки он не нужен, понадобится только для Chrome Web Store. Не теряй его.
