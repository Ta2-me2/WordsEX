import type {
	PackAvailability,
	Translator,
	TranslatorPack,
} from "../../core/ports";
import { CHROME_INFO } from "./chrome";

// Подделка Chrome Translator для E2E (DECISIONS п. 54). Глобалы у страницы и контент-скрипта
// разные, а localStorage и DOM общие. Тест ставит до загрузки страницы:
//   localStorage `words-ex:fake-translator` — availability (по умолчанию available);
//   localStorage `words-ex:fake-delay` — задержка перевода строки, мс;
//   localStorage `words-ex:fake-batch-size` — размер пачки перевода (`batchSizeOverride`).
// Сама подделка пишет `data-words-ex-translated` на `<html>` — сколько строк перевела на этой странице.
const root = () => document.documentElement;
const setting = (key: string) => localStorage.getItem(`words-ex:fake-${key}`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STEP_MS = 400;

export function createFakePack(): TranslatorPack {
	let installed = false;
	let translated = 0;
	const translator: Translator = {
		// Тот же ключ кэша, что у настоящего: тест видит запись `…:chrome:en-ru:1`.
		info: CHROME_INFO,
		async translateBatch(cues) {
			const delay = Number(setting("delay") ?? 0);
			const out: { id: string; ru: string }[] = [];
			for (const cue of cues) {
				const lines: string[] = [];
				for (const line of cue.text.split("\n")) {
					if (delay) await sleep(delay);
					lines.push(`ru: ${line}`);
					root().dataset.wordsExTranslated = String(++translated);
				}
				out.push({ id: cue.id, ru: lines.join("\n") });
			}
			return { items: out };
		},
	};
	return {
		availability: async () =>
			installed
				? "available"
				: ((setting("translator") as PackAvailability | null) ?? "available"),
		async install(onProgress) {
			for (const loaded of [0, 0.5, 1]) {
				onProgress(loaded);
				await sleep(STEP_MS);
			}
			installed = true;
			return translator;
		},
		open: async () => translator,
	};
}
