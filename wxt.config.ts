import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "wxt";
import { MANIFEST_KEY } from "./tools/extension-id";

// Постоянный профиль `npm run dev`: вход в Netflix и согласие YouTube переживают перезапуск.
// chrome-launcher пишет лог в папку профиля и падает, если её ещё нет.
const devProfile = resolve(".chrome-profile");
mkdirSync(devProfile, { recursive: true });

const DEV_PAGES = ["compare", "dictionary-coverage"];

export default defineConfig({
	srcDir: "src",
	// Всё импортируем явно из `#imports`: так видно, откуда что берётся.
	imports: false,
	// `nativeMessaging` нужен только пробе моста (этап М1a): выпускная сборка права не просит.
	manifest: ({ mode }) => ({
		name: "Words EX",
		description:
			"Смотреть сериалы на английском на слух и уносить слова в Words",
		minimum_chrome_version: "138",
		key: MANIFEST_KEY,
		action: { default_title: "Words EX" },
		permissions: [
			"sidePanel",
			"storage",
			"unlimitedStorage",
			"downloads",
			"tabCapture",
			"offscreen",
			...(mode === "development" || process.env.WXT_E2E
				? ["nativeMessaging"]
				: []),
		],
		// Тот же `COLLECT_COMMAND`: конфиг не может импортировать модуль с `#imports`. Нажатие на
		// странице видео даёт право на захват вкладки и сразу запускает «Собрать аудио».
		commands: {
			"collect-audio": {
				suggested_key: { default: "Alt+Shift+A" },
				description: "Собрать аудио фраз для Words",
			},
		},
	}),
	hooks: {
		// Dev-страницы слепого сравнения (этап 12) и покрытия словаря (13b): только в `npm run dev`
		// и сборке E2E.
		"entrypoints:resolved": (wxt, entrypoints) => {
			if (wxt.config.mode === "development" || process.env.WXT_E2E) return;
			for (const entry of entrypoints)
				if (DEV_PAGES.includes(entry.name)) entry.skipped = true;
		},
	},
	webExt: {
		startUrls: ["https://www.youtube.com"],
		chromiumProfile: devProfile,
		keepProfileChanges: true,
	},
});
