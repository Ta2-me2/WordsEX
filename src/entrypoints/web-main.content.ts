import { defineContentScript } from "#imports";
import { installSubtitleHook } from "../adapters/platforms/web/hook";

// Любые сайты: MAIN-мир кадров включённого сайта (DECISIONS п. 247). Без `matches` и записи в
// манифесте — фон вставляет его во все кадры вкладки перед `web.js` (`scripting.executeScript`).
export default defineContentScript({
	registration: "runtime",
	world: "MAIN",
	main() {
		installSubtitleHook();
	},
});
