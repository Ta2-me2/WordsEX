import { browser, defineContentScript } from "#imports";
import { SCOUT } from "../adapters/platforms/web/detect";
import { startScout } from "../adapters/platforms/web/scout";

// Разведчик (Л8): без `matches` и записи в манифесте — фон регистрирует его на всех сайтах, когда
// право есть и настройка включена.
export default defineContentScript({
	registration: "runtime",
	noScriptStartedPostMessage: true,
	main() {
		// Ролик двойника в E2E короткий: пороги задаёт тест. В остальных сборках этого кода нет.
		if (import.meta.env.WXT_E2E) {
			const key = "words-ex:scout-limits";
			void browser.storage.local.get(key).then((stored) =>
				startScout({
					...SCOUT,
					...(stored[key] as Partial<typeof SCOUT> | undefined),
				}),
			);
			return;
		}
		startScout();
	},
});
