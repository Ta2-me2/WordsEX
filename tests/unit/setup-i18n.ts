import { readFileSync } from "node:fs";
import { type Catalog, registerCatalog } from "../../src/core/i18n";
import type { LangCode } from "../../src/core/languages";
import { catalogLangs } from "../../tools/i18n";

// Каталоги строк (30a) в тестах — сразу, без загрузки: `uiLang.value = "ru"` даёт русский, как раньше.
for (const lang of catalogLangs())
	if (lang !== "en")
		registerCatalog(
			lang as LangCode,
			JSON.parse(
				readFileSync(`public/locales/${lang}.json`, "utf8"),
			) as Catalog,
		);
