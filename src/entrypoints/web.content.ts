import { defineContentScript } from "#imports";
import { startWebFrame } from "../adapters/platforms/web/frame";

// Любые сайты (этап Л3). Без `matches` и без записи в манифесте: на включённом сайте скрипт
// регистрирует фон (`registerContentScripts`, только верхняя страница) и вставляет его во все кадры
// вкладки (`scripting.executeScript`). Пока сайт не включён, расширение в него не встраивается.
export default defineContentScript({
	registration: "runtime",
	// Не слать `postMessage` в чужую страницу.
	noScriptStartedPostMessage: true,
	main() {
		startWebFrame();
	},
});
