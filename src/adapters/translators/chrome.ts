import {
	chromeCode,
	chromeNever,
	type LangCode,
	type LangPair,
	PACK_MB,
	pairKey,
} from "../../core/languages";
import type {
	PackAvailability,
	Translator,
	TranslatorPack,
} from "../../core/ports";
import type { TranslatorInfo } from "../../core/translation";

// Chrome Translator API (Chrome 138+). В lib.dom TypeScript 7 его нет — описываем, что берём.
interface NativeTranslator {
	translate(input: string, options?: { signal?: AbortSignal }): Promise<string>;
}

interface CreateMonitor {
	addEventListener(
		type: "downloadprogress",
		listener: (event: { loaded: number }) => void,
	): void;
}

interface TranslatorApi {
	availability(options: Languages): Promise<PackAvailability>;
	create(
		options: Languages & { monitor?: (monitor: CreateMonitor) => void },
	): Promise<NativeTranslator>;
}

type Languages = { sourceLanguage: string; targetLanguage: string };

const languages = (pair: LangPair): Languages => ({
	sourceLanguage: chromeCode(pair.from),
	targetLanguage: chromeCode(pair.to),
});

/**
 * Модель — пара языков (Я3); версия растёт, если меняется очистка или разбиение строк.
 * У `en → ru` ключ кэша прежний: `…:chrome:en-ru:1`.
 */
export const chromeInfo = (pair: LangPair): TranslatorInfo => ({
	provider: "chrome",
	model: pairKey(pair),
	promptVersion: 1,
	kind: "local",
});

export const CHROME_INFO: TranslatorInfo = chromeInfo({ from: "en", to: "ru" });

/**
 * Сколько МБ докачать для пары: пакеты идут через английский (Я0a). Пара без английского — две
 * ноги, `X → en` и `en → Y`; уже скачанная нога не в счёт. Общую библиотеку (21 МБ) не называем:
 * скачана ли она, не узнать. `present` — языки, чей пакет уже есть (Я10a, Н8): Chrome зовёт ногу
 * «downloadable», пока её не открыли, хотя файлы на диске и «скачивание» занимает полсекунды.
 */
export async function packMb(
	pair: LangPair,
	availability: (pair: LangPair) => Promise<PackAvailability>,
	present: ReadonlySet<LangCode> = new Set(),
): Promise<number> {
	const legs =
		pair.from === "en" || pair.to === "en"
			? [pair]
			: [
					{ from: pair.from, to: "en" as const },
					{ from: "en" as const, to: pair.to },
				];
	const states = await Promise.all(
		legs.map((leg) =>
			present.has(leg.from === "en" ? leg.to : leg.from)
				? "available"
				: availability(leg),
		),
	);
	return states.filter((s) => s !== "available").length * PACK_MB;
}

// Глобал `Translator` есть и в изолированном мире контент-скрипта; в service worker его нет (F14).
const api = () =>
	(globalThis as { Translator?: TranslatorApi }).Translator ?? null;

// По строкам: строки диалога — разные реплики, а перенос строки переводчик может съесть.
function wrap(native: NativeTranslator, pair: LangPair): Translator {
	const info = chromeInfo(pair);
	return {
		info,
		async translateBatch(cues, signal) {
			const out: { id: string; ru: string }[] = [];
			for (const cue of cues) {
				const lines: string[] = [];
				for (const line of cue.text.split("\n"))
					lines.push(await native.translate(line, { signal }));
				out.push({ id: cue.id, ru: lines.join("\n") });
			}
			return { items: out };
		},
	};
}

/** Встроенный переводчик Chrome: один экземпляр на пару и вкладку. */
export function createChromePack(): TranslatorPack {
	const ready = new Map<string, Promise<Translator>>();
	// Языки доступных пар вкладки, кроме английского: их пакеты уже на диске (Н8).
	const present = new Set<LangCode>();
	const create = (pair: LangPair, monitor?: (m: CreateMonitor) => void) => {
		const translator = api();
		if (!translator)
			return Promise.reject(new Error("Translator API недоступен"));
		const key = pairKey(pair);
		const created = translator
			.create({ ...languages(pair), monitor })
			.then((native) => wrap(native, pair));
		// Не вышло (нет жеста, сеть) — следующий вызов пробует заново.
		created.catch(() => {
			if (ready.get(key) === created) ready.delete(key);
		});
		ready.set(key, created);
		return created;
	};
	const availability = async (pair: LangPair): Promise<PackAvailability> => {
		const translator = api();
		if (!translator) return "unavailable";
		if (chromeNever(pair)) return "unsupported";
		try {
			const state = await translator.availability(languages(pair));
			if (state === "available")
				for (const lang of [pair.from, pair.to])
					if (lang !== "en") present.add(lang);
			// Переводчик в браузере есть, а пары нет.
			return state === "unavailable" ? "unsupported" : state;
		} catch (error) {
			// Например, Permissions-Policy сайта запрещает переводчик.
			console.warn("[Words EX] Translator API отказал", error);
			return "unavailable";
		}
	};
	return {
		availability,
		// `create` — сразу, без await до него: скачивание требует жеста пользователя.
		install: (pair, onProgress) =>
			ready.get(pairKey(pair)) ??
			create(pair, (m) =>
				m.addEventListener("downloadprogress", (e) => onProgress(e.loaded)),
			),
		open: (pair) => ready.get(pairKey(pair)) ?? create(pair),
		downloadMb: (pair) => packMb(pair, availability, present),
	};
}
