import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "tests/e2e",
	// Каждый тест поднимает свой браузер с расширением — по одному за раз.
	workers: 1,
	reporter: "list",
});
