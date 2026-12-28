import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "wxt";
import { MANIFEST_KEY } from "./tools/extension-id";

// Постоянный профиль `npm run dev`: вход в Netflix и согласие YouTube переживают перезапуск.
// chrome-launcher пишет лог в папку профиля и падает, если её ещё нет.
const devProfile = resolve(".chrome-profile");
mkdirSync(devProfile, { recursive: true });

// Dev-точки входа: страницы слепого сравнения (этап 12) и покрытия словаря (13b), проба «любых
// сайтов» (Л1). Только в `npm run dev` и сборке E2E.
const DEV_ENTRIES = ["compare", "dictionary-coverage", "web-probe"];
const DEV = (mode: string) => mode === "development" || !!process.env.WXT_E2E;
// Сборка для Chrome Web Store (`npm run zip:store`, этап 31): без `key`, своя папка.
const STORE = !!process.env.WXT_STORE;

export default defineConfig({
	srcDir: "src",
	// Всё импортируем явно из `#imports`: так видно, откуда что берётся.
	imports: false,
	...(STORE && { outDirTemplate: "{{browser}}-mv{{manifestVersion}}-store" }),
	manifest: () => ({
		// Название, описание и команда — из `public/_locales` (30b, `npm run i18n`): на языке браузера.
		name: "__MSG_extName__",
		short_name: "Words EX",
		description: "__MSG_extDescription__",
		default_locale: "en",
		minimum_chrome_version: "138",
		// ID закрепляет ключ (dev, E2E, zip). Магазин поле не принимает — у него ID от `key.pem`
		// первой загрузки (DECISIONS п. 302).
		...(!STORE && { key: MANIFEST_KEY }),
		// Подсказка у значка — короткое имя, без пояснения из названия (п. 318).
		action: { default_title: "Words EX" },
		permissions: [
			"sidePanel",
			"storage",
			"unlimitedStorage",
			"downloads",
			"tabCapture",
			"offscreen",
			// Мост к Words (docs/BRIDGE.md): Native Messaging к `words-bridge` внутри Words.app.
			"nativeMessaging",
			// Любые сайты (Л3, DECISIONS п. 204): вставка скрипта во все кадры вкладки и регистрация
			// скрипта для включённых сайтов.
			"scripting",
		],
		// Само право на сайты необязательное: его просит панель один раз по жесту (F15).
		optional_host_permissions: ["<all_urls>"],
		// В сборке E2E право выдано заранее: окно Chrome с запросом права тест нажать не может.
		...(process.env.WXT_E2E && { host_permissions: ["<all_urls>"] }),
		// Тот же `COLLECT_COMMAND`: конфиг не может импортировать модуль с `#imports`. Нажатие на
		// странице видео даёт право на захват вкладки и сразу запускает «Собрать аудио».
		commands: {
			"collect-audio": {
				// ⌃R / Alt+R — «record» (27j): ⌥⇧A на Mac не срабатывал. Chrome берёт это сочетание только
				// при установке; у установленного расширения его меняют в chrome://extensions/shortcuts.
				suggested_key: { default: "Alt+R", mac: "MacCtrl+R" },
				description: "__MSG_collectAudio__",
			},
		},
	}),
	hooks: {
		"entrypoints:resolved": (wxt, entrypoints) => {
			if (DEV(wxt.config.mode)) return;
			for (const entry of entrypoints)
				if (DEV_ENTRIES.includes(entry.name)) entry.skipped = true;
		},
	},
	webExt: {
		startUrls: ["https://www.youtube.com"],
		chromiumProfile: devProfile,
		keepProfileChanges: true,
	},
});
