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

const LANGUAGES: Languages = { sourceLanguage: "en", targetLanguage: "ru" };

/** Модель — пара языков; версия растёт, если меняется очистка или разбиение строк. */
export const CHROME_INFO: TranslatorInfo = {
	provider: "chrome",
	model: "en-ru",
	promptVersion: 1,
	kind: "local",
};

// Глобал `Translator` есть и в изолированном мире контент-скрипта; в service worker его нет (F14).
const api = () =>
	(globalThis as { Translator?: TranslatorApi }).Translator ?? null;

// По строкам: строки диалога — разные реплики, а перенос строки переводчик может съесть.
function wrap(native: NativeTranslator): Translator {
	return {
		info: CHROME_INFO,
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

/** Встроенный переводчик Chrome en→ru: один экземпляр на вкладку. */
export function createChromePack(): TranslatorPack {
	let ready: Promise<Translator> | null = null;
	const create = (monitor?: (m: CreateMonitor) => void) => {
		const translator = api();
		if (!translator)
			return Promise.reject(new Error("Translator API недоступен"));
		const created = translator.create({ ...LANGUAGES, monitor }).then(wrap);
		// Не вышло (нет жеста, сеть) — следующий вызов пробует заново.
		created.catch(() => {
			if (ready === created) ready = null;
		});
		ready = created;
		return created;
	};
	return {
		async availability() {
			try {
				return (await api()?.availability(LANGUAGES)) ?? "unavailable";
			} catch (error) {
				// Например, Permissions-Policy сайта запрещает переводчик.
				console.warn("[Words EX] Translator API отказал", error);
				return "unavailable";
			}
		},
		// `create` — сразу, без await до него: скачивание требует жеста пользователя.
		install: (onProgress) =>
			ready ??
			create((m) =>
				m.addEventListener("downloadprogress", (e) => onProgress(e.loaded)),
			),
		open: () => ready ?? create(),
	};
}
