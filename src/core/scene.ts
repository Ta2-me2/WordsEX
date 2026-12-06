import type { Cue } from "./cues";
import { type DictEntry, dictKey } from "./dictionary";
import type { LangCode } from "./languages";
import { isTemplatePair, PAIR_SCENE_VERSION } from "./llm/prompt-pair";
import type { LookupAnswer, Translator } from "./ports";
import type { ChatRequest, SceneRequest } from "./translation";

// Слой 2 попапа (F5) и «Объясни фразу» (F13): сначала кэш, потом LLM, ответ — в кэш.
// Попадание в кэш — 0 запросов и 0 строк `usage`.

/** Растёт с любой правкой `LOOKUP_SYSTEM`, `EXPLAIN_SYSTEM` и их текста запроса: старый кэш — другим промптом. */
export const SCENE_PROMPT_VERSION = 5;

/** Значение в сцене (SPEC §5, `lookups`). */
export interface LookupRow {
	/** `hash(lemma, cueText)` */
	key: string;
	/** Начальная форма слова в этой реплике; `meaningInContext` — её значение. */
	lemma: string;
	meaningInContext: string;
	model: string;
	createdAt: number;
}

/** Объяснение реплики (SPEC §5, `explanations`). */
export interface ExplanationRow {
	/** `hash(cueText + context + clicked word)` */
	key: string;
	text: string;
	model: string;
	createdAt: number;
}

/** Кэш слоя 2. БД живёт в фоне, контент-скрипт ходит к ней сообщениями. */
export interface SceneStore {
	getLookup(key: string): Promise<LookupRow | null>;
	putLookup(row: LookupRow): Promise<void>;
	getExplanation(key: string): Promise<ExplanationRow | null>;
	putExplanation(row: ExplanationRow): Promise<void>;
}

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

/** Лемма слова для ключа кэша: `ran` и `run` в одной реплике — одно значение. Нет статьи — само слово. */
export const lemmaOf = (word: string, entries: readonly DictEntry[]) =>
	entries[0]?.lemma ?? dictKey(word);

/**
 * Хвост ключа по паре. `en → ru` — без хвоста, `en → en` — `en` (27h): прежние ключи прежние.
 * Пары по шаблону (Я4b) — язык реплики, язык значений и версия шаблонов.
 */
const pairTail = (lang: LangCode, from: LangCode) => {
	const pair = { from, to: lang };
	if (isTemplatePair(pair)) return [from, lang, PAIR_SCENE_VERSION];
	return lang === "ru" ? [] : [lang];
};

/** Ключ `lookups`: лемма и текст реплики (SPEC §5). Соседи в ключ не входят. */
export const lookupKey = (
	lemma: string,
	cue: Cue,
	lang: LangCode = "ru",
	from: LangCode = "en",
) =>
	sha256(
		JSON.stringify([
			SCENE_PROMPT_VERSION,
			lemma,
			cue.text,
			...pairTail(lang, from),
		]),
	);

/** Ключ `explanations`: текст реплики, соседей и слово клика (SPEC §5) — у каждого слова своё объяснение. */
export const explainKey = (
	req: SceneRequest,
	lang: LangCode = "ru",
	from: LangCode = req.from ?? "en",
) =>
	sha256(
		JSON.stringify([
			SCENE_PROMPT_VERSION,
			req.before.map((cue) => cue.text),
			req.cue.text,
			req.after.map((cue) => cue.text),
			req.term ? dictKey(req.term) : null,
			...pairTail(lang, from),
		]),
	);

/** Ответ слоя 2: текст (из кэша или от LLM) или «нужен ключ». */
export type SceneAnswer =
	| { kind: "text"; text: string; cached: boolean }
	| { kind: "needs-key" };

/** Значение сохранённого слова: начальная форма и её значение или «нужен ключ». */
export type MeaningAnswer =
	| ({ kind: "word"; cached: boolean } & LookupAnswer)
	| { kind: "needs-key" };

// Кэш — не главное: не прочитался или не записался — запрос всё равно идёт, ответ всё равно показан.
async function quietly<T>(what: string, job: Promise<T>): Promise<T | null> {
	try {
		return await job;
	} catch (error) {
		console.warn(`[Words EX] кэш слоя 2: ${what}`, error);
		return null;
	}
}

/**
 * Значение в сцене и объяснение. `translator` — облачный переводчик пары «язык реплики → язык
 * значений» по текущим настройкам (Я4b); `null` или переводчик без LLM (Chrome) — «нужен ключ».
 * Кэш читается и без ключа: уже оплаченное показываем всегда. Отмена — исключение, в кэш ничего
 * не пишется.
 */
export function createScene({
	translator,
	store,
	now = Date.now,
	lang = () => "ru",
}: {
	translator: (from: LangCode) => Translator | null;
	store: SceneStore;
	now?: () => number;
	/** Язык значений (27h): по нему — свой кэш. */
	lang?: () => LangCode;
}) {
	// Реплика без языка — английская: так шли запросы до блока Я.
	const fromOf = (req: SceneRequest): LangCode => req.from ?? "en";
	return {
		/**
		 * Есть облачный переводчик этой пары: на неанглийской дорожке без него «+» нет (Я4b).
		 * Внутри `computed` следит за настройками: ключ ввели — «+» появился.
		 */
		asks(from: LangCode): boolean {
			return Boolean(translator(from)?.lookup);
		},

		async meaning(
			req: SceneRequest & { term: string },
			lemma: string,
			signal?: AbortSignal,
		): Promise<MeaningAnswer> {
			const key = await lookupKey(lemma, req.cue, lang(), fromOf(req));
			const cached = await quietly("чтение", store.getLookup(key));
			signal?.throwIfAborted();
			if (cached)
				return {
					kind: "word",
					lemma: cached.lemma,
					meaning: cached.meaningInContext,
					cached: true,
				};
			const t = translator(fromOf(req));
			if (!t?.lookup) return { kind: "needs-key" };
			const answer = await t.lookup(req, signal);
			await quietly(
				"запись",
				store.putLookup({
					key,
					lemma: answer.lemma,
					meaningInContext: answer.meaning,
					model: t.info.model,
					createdAt: now(),
				}),
			);
			return { kind: "word", ...answer, cached: false };
		},

		/** Из кэша текст приходит в `onText` целиком, одним куском. */
		async explain(
			req: SceneRequest,
			signal?: AbortSignal,
			onText?: (delta: string) => void,
		): Promise<SceneAnswer> {
			const key = await explainKey(req, lang(), fromOf(req));
			const cached = await quietly("чтение", store.getExplanation(key));
			signal?.throwIfAborted();
			if (cached) {
				onText?.(cached.text);
				return { kind: "text", text: cached.text, cached: true };
			}
			const t = translator(fromOf(req));
			if (!t?.explain) return { kind: "needs-key" };
			const text = await t.explain(req, signal, onText);
			await quietly(
				"запись",
				store.putExplanation({
					key,
					text,
					model: t.info.model,
					createdAt: now(),
				}),
			);
			return { kind: "text", text, cached: false };
		},

		/** Вопрос в мини-чате (27d): без кэша — вопросы у всех свои. */
		async chat(
			req: ChatRequest,
			signal?: AbortSignal,
			onText?: (delta: string) => void,
		): Promise<SceneAnswer> {
			const t = translator(fromOf(req));
			if (!t?.chat) return { kind: "needs-key" };
			const text = await t.chat(req, signal, onText);
			return { kind: "text", text, cached: false };
		},
	};
}

/** Слой 2 для попапа: `createScene` по настройкам вкладки. */
export type Scene = ReturnType<typeof createScene>;
