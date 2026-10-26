# Words EX

Расширение Chrome для YouTube и Netflix. С ним сериалы на английском смотрятся на слух: непонятную фразу можно откатить и подсмотреть, а слова уходят в Words готовыми карточками.

Что строим — [docs/SPEC.md](docs/SPEC.md), порядок работ — [docs/ROADMAP.md](docs/ROADMAP.md), технические решения — [docs/DECISIONS.md](docs/DECISIONS.md).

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
| `npm run zip` | Zip для друзей в `.output/` |
| `npm run e2e` | Сборка и E2E-тесты в Chromium из Playwright |

**Dev-профиль.** `npm run dev` запускает Chrome с профилем в `.chrome-profile/`. Вход в Netflix и настройки YouTube сохраняются между запусками. В этом профиле один раз включите «Режим разработчика» в `chrome://extensions`: без него Chrome stable выключает распакованное расширение, и на сайтах нет ни кнопки, ни скриптов.

**Другой браузер.** Если Chrome не установлен, `npm run dev` падает с «No Chrome installations found». Тогда путь к любому Chromium передаётся через `CHROME_PATH`, например к Dia:

```bash
CHROME_PATH="/Applications/Dia.app/Contents/MacOS/Dia" npm run dev
```

Chromium из Playwright тоже подойдёт для YouTube, но Netflix в нём не играет: в нём нет Widevine.

**Загрузить сборку вручную.** `npm run build` → `chrome://extensions` → «Режим разработчика» → «Загрузить распакованное» → `.output/chrome-mv3`. ID расширения всегда `lmnfdianmjjpnibeccgjmfamhmhgeedj`, из какой бы папки оно ни было загружено: его закрепляет `manifest.key`.

**Ключ.** Закрытый ключ расширения лежит в `~/.words-ex/key.pem` и в репозиторий не попадает. Для сборки он не нужен, понадобится только для Chrome Web Store. Не теряй его.
