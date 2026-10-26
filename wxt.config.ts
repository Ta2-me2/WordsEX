import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "wxt";
import { MANIFEST_KEY } from "./tools/extension-id";

// Постоянный профиль `npm run dev`: вход в Netflix и согласие YouTube переживают перезапуск.
// chrome-launcher пишет лог в папку профиля и падает, если её ещё нет.
const devProfile = resolve(".chrome-profile");
mkdirSync(devProfile, { recursive: true });

export default defineConfig({
	srcDir: "src",
	// Всё импортируем явно из `#imports`: так видно, откуда что берётся.
	imports: false,
	manifest: {
		name: "Words EX",
		description:
			"Смотреть сериалы на английском на слух и уносить слова в Words",
		minimum_chrome_version: "138",
		key: MANIFEST_KEY,
		action: { default_title: "Words EX" },
		permissions: ["sidePanel", "storage", "unlimitedStorage"],
	},
	webExt: {
		startUrls: ["https://www.youtube.com"],
		chromiumProfile: devProfile,
		keepProfileChanges: true,
	},
});
