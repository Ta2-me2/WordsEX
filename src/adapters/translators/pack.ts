import type { TranslatorPack } from "../../core/ports";
import { createChromePack } from "./chrome";
import { createFakePack } from "./fake";

/** Переводчик без ключа. В сборке E2E — подделка: в Chromium Playwright нет Translator API. */
export const createTranslatorPack = (): TranslatorPack =>
	import.meta.env.WXT_E2E ? createFakePack() : createChromePack();
