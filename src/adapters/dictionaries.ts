import {
	type DictState,
	type DictStates,
	dictStatesOf,
	hasLangDict,
} from "../core/dict-state";
import type { DictBundle, DictMeta } from "../core/dictionary";
import { isLangCode, type LangCode } from "../core/languages";
import {
	ensureLangDictionary,
	langDictionaries,
	langDictionaryVersion,
	removeLangDictionary,
} from "../db/dictionary";
import type { WordsDb } from "../db/schema";
import type { VideoLangs } from "./platforms/video-langs";

// Словари других языков в фоне (Я6, DECISIONS п. 283). Словарь грузится по первому `ensure` —
// попап открыл видео на этом языке. В базе — только словари изучаемых языков и выбранных в панели
// для видео (этап 32): ненужный удаляется. Состояния по языкам — в `storage.local`, их читают попап
// и панель.

export interface LangDictDeps {
	db: WordsDb;
	/** `dictionaries/<язык>.meta.json` расширения. */
	meta(lang: LangCode): Promise<DictMeta>;
	/** `dictionaries/<язык>.json.gz`, разжатый. */
	bundle(lang: LangCode): Promise<DictBundle>;
	/** Чьи словари нужны: изучаемые языки и выбранные в панели для видео (`dictLangsOf`). */
	wanted(): Promise<readonly LangCode[]>;
	/** Запись состояний в `storage.local`. */
	publish(states: DictStates): Promise<void>;
	/** Прежние состояния: после перезапуска фона. */
	stored(): Promise<unknown>;
	now?: () => number;
	log?: (line: string) => void;
}

/**
 * Языки, чьи словари держим: изучаемые, выбранные в «Языке видео» и на сайтах — дорожкой или своим
 * файлом (этап 32).
 */
export const dictLangsOf = (
	learning: readonly LangCode[],
	chosen: VideoLangs,
	pinned: readonly string[] = [],
): LangCode[] => [
	...new Set([
		...learning,
		...Object.values(chosen).map((v) => v.lang),
		...pinned.filter(isLangCode),
	]),
];

const NONE: DictState = { state: "none" };
// Прогресс пишем не чаще, чем через процент: у финского 240 пачек.
const STEP = 0.01;

export function createLangDictionaries(deps: LangDictDeps) {
	const states: DictStates = {};
	const jobs = new Map<LangCode, Promise<void>>();
	let queue: Promise<unknown> = Promise.resolve();
	let writing: Promise<void> = Promise.resolve();
	const now = deps.now ?? Date.now;

	// Записи идут по очереди: поздний прогресс не перетрёт «готово».
	const publish = () => {
		const snapshot = { ...states };
		writing = writing
			.then(() => deps.publish(snapshot))
			.catch((error: unknown) =>
				console.warn("[Words EX] состояние словарей не записалось", error),
			);
		return writing;
	};
	const set = (lang: LangCode, state: DictState | undefined) => {
		if (state) states[lang] = state;
		else delete states[lang];
		return publish();
	};

	const needed = async (lang: LangCode) => (await deps.wanted()).includes(lang);

	async function run(lang: LangCode, version: string) {
		const started = now();
		let shown = -1;
		try {
			const loaded = await ensureLangDictionary(
				deps.db,
				lang,
				version,
				() => deps.bundle(lang),
				(done) => {
					if (done < 1 && done - shown < STEP) return;
					shown = done;
					if (done < 1) void set(lang, { state: "loading", done });
				},
				now,
			);
			// Пока грузился, язык сняли — в базе ему не место.
			if (!(await needed(lang))) {
				await removeLangDictionary(deps.db, lang);
				await set(lang, undefined);
				return;
			}
			await set(lang, { state: "ready" });
			if (loaded)
				deps.log?.(
					`[Words EX] словарь ${lang} ${version} загружен за ${now() - started} мс`,
				);
		} catch (error) {
			console.warn(`[Words EX] словарь ${lang} не загрузился`, error);
			await set(lang, { state: "error" });
		}
	}

	/**
	 * Сверка с нужными языками: словари остальных — из базы, их состояния — прочь. Загрузка,
	 * которая идёт, доходит до конца и убирает себя сама (`run`).
	 */
	async function prune(): Promise<void> {
		const keep = new Set(await deps.wanted());
		for (const lang of await langDictionaries(deps.db))
			if (!keep.has(lang) && !jobs.has(lang))
				await removeLangDictionary(deps.db, lang);
		let changed = false;
		for (const lang of Object.keys(states) as LangCode[]) {
			if (jobs.has(lang)) continue;
			// `none` и `error` пересчитает следующий `ensure`: язык могли отметить.
			const state = states[lang]?.state;
			if (!keep.has(lang) || state === "none" || state === "error") {
				delete states[lang];
				changed = true;
			}
		}
		if (changed) await publish();
	}

	const api = {
		/**
		 * Словарь языка видео: готов — `ready`, иначе загрузка встаёт в очередь (языки — по одному)
		 * и ответ сразу — `loading`. Язык не нужен или своего словаря нет — `none`.
		 */
		async ensure(lang: LangCode): Promise<DictState> {
			if (!hasLangDict(lang) || !(await needed(lang))) {
				if (hasLangDict(lang) && states[lang]?.state !== "none")
					await set(lang, NONE);
				return NONE;
			}
			const running = jobs.get(lang);
			if (running) return states[lang] ?? { state: "loading", done: 0 };
			let version: string;
			try {
				version = (await deps.meta(lang)).version;
			} catch (error) {
				console.warn(`[Words EX] словарь ${lang}: нет meta`, error);
				await set(lang, { state: "error" });
				return { state: "error" };
			}
			if ((await langDictionaryVersion(deps.db, lang)) === version) {
				if (states[lang]?.state !== "ready")
					await set(lang, { state: "ready" });
				return { state: "ready" };
			}
			const loading: DictState = { state: "loading", done: 0 };
			await set(lang, loading);
			const job = queue.then(() => run(lang, version));
			queue = job;
			jobs.set(lang, job);
			void job.finally(() => jobs.delete(lang));
			return loading;
		},

		prune,

		/**
		 * Словарь языка готов к поиску (Я7b): известные слова из Words ищут в нём леммы. Загрузку
		 * ставит, как `ensure`, и ждёт её конца. Язык не нужен или словаря нет — `false`.
		 */
		async ready(lang: LangCode): Promise<boolean> {
			const state = await api.ensure(lang);
			if (state.state === "ready") return true;
			await jobs.get(lang);
			return states[lang]?.state === "ready";
		},

		/**
		 * Старт фона: загрузки прежнего фона оборвались (запись `meta` — последней, база цела),
		 * их `loading` снимаем — попап, не видя состояния, спросит `ensure` заново.
		 */
		async start(): Promise<void> {
			const before = dictStatesOf(await deps.stored());
			const ready = new Set(await langDictionaries(deps.db));
			for (const [lang, state] of Object.entries(before) as [
				LangCode,
				DictState,
			][])
				if (state.state === "ready" && ready.has(lang)) states[lang] = state;
			await publish();
			await prune();
		},

		/** Состояние в памяти фона (тесты). */
		state: (lang: LangCode): DictState | undefined => states[lang],
		/** Загрузка языка, если идёт (тесты). */
		job: (lang: LangCode) => jobs.get(lang),
	};
	return api;
}

export type LangDictionaries = ReturnType<typeof createLangDictionaries>;
