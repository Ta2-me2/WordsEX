import { defineConfig } from "vitest/config";
import { WxtVitest } from "wxt/testing/vitest-plugin";

export default defineConfig({
	plugins: [WxtVitest()],
	test: {
		include: ["tests/unit/**/*.test.ts"],
		// Каталоги строк интерфейса (этап 30a).
		setupFiles: ["tests/unit/setup-i18n.ts"],
	},
});
