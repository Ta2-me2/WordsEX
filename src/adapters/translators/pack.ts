import type { TranslatorPack } from "../../core/ports";
import { createChromePack } from "./chrome";
import { createFakePack } from "./fake";

/** Переводчик без ключа. В сборке E2E — подделка: в Chromium Playwright нет Translator API. */
export const createTranslatorPack = (): TranslatorPack =>
	import.meta.env.WXT_E2E ? createFakePack() : createChromePack();

/**
 * Размер пачки перевода. В сборке E2E тест задаёт его через localStorage сайта
 * (`words-ex:fake-batch-size`): в двойниках 5 фраз, а «сеть пропала посреди серии» требует
 * нескольких пачек. В обычной сборке — по умолчанию (`BATCH_SIZE`).
 */
export const batchSizeOverride = (): number | undefined =>
	import.meta.env.WXT_E2E
		? Number(localStorage.getItem("words-ex:fake-batch-size")) || undefined
		: undefined;
