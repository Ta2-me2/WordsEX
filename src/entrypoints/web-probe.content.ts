import { defineContentScript } from "#imports";
import { startWebProbe } from "../adapters/platforms/web/probe-frame";

// Dev-проба любых сайтов (этап Л1). Без `matches` и без записи в манифесте: скрипт вставляет
// фон через `scripting.executeScript` во все кадры вкладки. В выпускную сборку не входит
// (`wxt.config.ts`, DEV_ENTRIES).
export default defineContentScript({
	registration: "runtime",
	// Не слать `postMessage` в чужую страницу.
	noScriptStartedPostMessage: true,
	main() {
		startWebProbe();
	},
});
