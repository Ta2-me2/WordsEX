# Chrome Web Store — что вписывать

Этап 31 (DECISIONS п. 302). Поля дашборда магазина — по вкладкам. Тексты для полей — на английском: так их читает ревьюер; полные описания карточки на 30 языках — `store/listing/<код>.txt`.

## Сборка

- Первая загрузка: `npm run zip:store -- --with-key` → `.output/words-ex-<версия>-store-with-key.zip`. В архиве — закрытый ключ `key.pem`: по нему магазин оставляет ID `lmnfdianmjjpnibeccgjmfamhmhgeedj`, и мост к Words работает без правки Words. Этот архив — только в магазин, после загрузки удалить.
- Следующие загрузки: `npm run zip:store` → `.output/words-ex-<версия>-store.zip`, версия в `package.json` каждый раз больше (п. 295).
- Скрипт сам проверяет пакет (`tools/store-check.ts`): нет `key`, коды `_locales` — из списка Chrome, название ≤ 75, описание ≤ 132, нет dev-страниц, `eval`, `new Function`.
- Если магазин не принял `key.pem` или дал другой ID — новый ID добавить в `allowed_origins` посредника в Words (BRIDGE.md, правка в проекте Words).

## Обновление

1. [Кабинет разработчика](https://chrome.google.com/webstore/devconsole) → Words EX → **Package** → **Upload new package** → `.output/words-ex-<версия>-store.zip`.
2. **Store listing**: выбрать язык, вставить описание из `store/listing/<код>.txt` (по кнопке — `../Posts/store/СКОПИРОВАТЬ ОПИСАНИЯ.html`), **Save draft**. Краткое описание приходит из пакета.
3. **Submit for review**. После проверки Chrome обновит расширение у всех сам, обычно за несколько часов.

## Store listing

- **Название** — из манифеста, на языке браузера: `Words EX: Language Learning with Subtitles` и ещё 29 переводов в `store/names.json` (п. 318). YouTube и Netflix — только в описании.
- **Краткое описание** — из манифеста (`extDescription`), на языке браузера.
- **Полное описание** — `store/listing/<код>.txt` целиком; код файла = язык в дашборде (`en`, `pt_BR`, `zh_CN`…). Грузинского и казахского у магазина нет.
- **Категория** — Education. **Язык** — English.
- **Значок** — `public/icon/128.png` (уже в пакете).
- **Скриншоты** — `store/images/screenshot-*.png`, 1280×800.
- **Малая промо-плитка** — `store/images/promo-440x280.png`.
- **Домашняя страница** — `https://ta2-me2.github.io/WordsEX/`.
- **Поддержка** — `https://github.com/Ta2-me2/WordsEX/issues`.

## Privacy practices

**Single purpose description**

> Words EX helps people learn a language from videos by ear: it shows subtitles only when you want them, moves through the video phrase by phrase, translates lines and words, and saves the words you mark to the Words app for macOS.

**Permission justification**

| Право | Текст |
|---|---|
| `sidePanel` | The side panel is the extension's main window: episode subtitles, marked words, translator choice and settings. |
| `storage` | Stores the user's settings and the API keys they enter for cloud translators, locally in the browser. |
| `unlimitedStorage` | Bilingual dictionaries for 30 languages, cached subtitles and translations, and short audio clips of phrases are kept in IndexedDB and exceed the default quota. |
| `downloads` | Saves files the user exports: subtitles (.srt, .md) and word packs (.wordspack) for the Words app. |
| `tabCapture` | When the user records a phrase (button or shortcut), captures the tab's audio so the word card in Words has the actor's voice. Audio stays on the computer. |
| `offscreen` | Hosts the audio recorder for tabCapture (reason USER_MEDIA): a service worker cannot record media. |
| `nativeMessaging` | Talks to the Words app on the same Mac (native host `words-bridge` inside Words.app): sends marked words and audio, reads the list of known words. Nothing goes over the network. |
| `scripting` | Only for sites the user turns on in the panel ("Find players on all sites" or a single site): injects the subtitle overlay into the video player of that page. |
| Host permission `<all_urls>` (optional) | Requested at runtime only when the user turns on "Find players on all sites", to find a video player and its subtitles on other video sites. Off by default. |
| Content scripts on `youtube.com`, `netflix.com` | Read the subtitles of the current video and show the overlay and controls on the player. |

**Are you using remote code?** — No. All code is in the package; the extension does not load or evaluate scripts from the network. Cloud translators return text (JSON), not code.

**Data usage** — отметить:
- **Website content** — subtitle lines and words the user translates are sent to the cloud translator the user chose (Gemini, Claude or their own OpenAI-compatible server), only with the user's own API key. By default the on-device Chrome translator is used and nothing is sent.
- **Authentication information** — API keys the user enters are stored locally and sent only to the provider they belong to.

Остальное (личные данные, здоровье, финансы, переписка, местоположение, история, активность) — не отмечать.

Три подтверждения — отметить все: данные не продаются третьим лицам, не используются для целей вне единственной цели, не используются для оценки кредитоспособности.

**Privacy policy URL** — `https://ta2-me2.github.io/WordsEX/privacy.html` (`store/site/privacy.html`, GitHub Pages из `.github/workflows/pages.yml`).

## Distribution

- Сначала **Unlisted** — ставится только по ссылке. Потом — Public.
- Регионы — все.
