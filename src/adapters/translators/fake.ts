import { type LangPair, pairKey } from "../../core/languages";
import type {
	PackAvailability,
	Translator,
	TranslatorPack,
} from "../../core/ports";
import { chromeInfo, packMb } from "./chrome";

// Подделка Chrome Translator для E2E (DECISIONS п. 54). Глобалы у страницы и контент-скрипта
// разные, а localStorage и DOM общие. Тест ставит до загрузки страницы:
//   localStorage `words-ex:fake-translator` — availability всех пар (по умолчанию available);
//   localStorage `words-ex:fake-translator-<from>-<to>` — availability одной пары, сильнее общей (Я3);
//   localStorage `words-ex:fake-delay` — задержка перевода строки, мс;
//   localStorage `words-ex:fake-batch-size` — размер пачки перевода (`batchSizeOverride`).
// Перевод строки — `<язык значений>: строка` (`ru: …`, как до Я3). Сама подделка пишет
// `data-words-ex-translated` на `<html>` — сколько строк перевела на этой странице.
const root = () => document.documentElement;
const setting = (key: string) => localStorage.getItem(`words-ex:fake-${key}`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STEP_MS = 400;

export function createFakePack(): TranslatorPack {
	const installed = new Set<string>();
	let translated = 0;
	const translator = (pair: LangPair): Translator => ({
		// Тот же ключ кэша, что у настоящего: тест видит запись `…:chrome:de-ru:1`.
		info: chromeInfo(pair),
		async translateBatch(cues) {
			const delay = Number(setting("delay") ?? 0);
			const out: { id: string; ru: string }[] = [];
			for (const cue of cues) {
				const lines: string[] = [];
				for (const line of cue.text.split("\n")) {
					if (delay) await sleep(delay);
					lines.push(`${pair.to}: ${line}`);
					root().dataset.wordsExTranslated = String(++translated);
				}
				out.push({ id: cue.id, ru: lines.join("\n") });
			}
			return { items: out };
		},
	});
	const availability = async (pair: LangPair): Promise<PackAvailability> =>
		installed.has(pairKey(pair))
			? "available"
			: (((setting(`translator-${pairKey(pair)}`) ??
					setting("translator")) as PackAvailability | null) ?? "available");
	return {
		availability,
		async install(pair, onProgress) {
			for (const loaded of [0, 0.5, 1]) {
				onProgress(loaded);
				await sleep(STEP_MS);
			}
			installed.add(pairKey(pair));
			// Ноги пары через английский — тоже скачаны.
			if (pair.from !== "en" && pair.to !== "en") {
				installed.add(pairKey({ from: pair.from, to: "en" }));
				installed.add(pairKey({ from: "en", to: pair.to }));
			}
			return translator(pair);
		},
		open: async (pair) => translator(pair),
		downloadMb: (pair) => packMb(pair, availability),
	};
}
