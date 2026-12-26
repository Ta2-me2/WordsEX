import { coveredByLlm, llmPhrases, wordCount } from "./asr";
import type { Cue } from "./cues";
import { localDecimal, t, uiLang } from "./i18n";
import { isLangCode, type LangCode, type LangPair } from "./languages";
import { isTemplatePair, PAIR_PROMPT_VERSION } from "./llm/prompt-pair";

/** Кто переводит (F14): по провайдеру, модели и версии промпта живёт кэш. */
export interface TranslatorInfo {
	provider: string;
	model: string;
	/** Растёт, когда меняется то, что уходит переводчику: промпт, очистка, разбиение строк. */
	promptVersion: number;
	kind: "local" | "cloud";
	/** Имя для меню; в ключ кэша не входит. */
	label?: string;
	/** Короткое имя для подсказок: «Claude переведёт заново». */
	name?: string;
	/** Чей ключ нужен: «нужен ключ Anthropic». */
	vendor?: string;
	/** Сколько пачек переводить одновременно (F14 «лимиты»); по умолчанию 1. */
	parallel?: number;
	/** Сколько запросов в минуту разрешает тариф; нет — не ограничиваем. */
	rpm?: number;
	/** Цена за 1M токенов (F14); есть только у платных. */
	price?: Price;
	/**
	 * Язык значений (27h, Я4a): `en` — пересказ простым английским и ответы по-английски. Нет —
	 * русский: так у прежних переводов тот же ключ кэша.
	 */
	lang?: LangCode;
	/**
	 * Язык дорожки (Я4a): есть — реплики переводятся шаблоном пары (`prompt-pair.ts`). Нет —
	 * английский, проверенные промпты `en → ru` и `en → en`.
	 */
	from?: LangCode;
	/** Custom API (27i): нормализованный адрес сервера; входит в ключ кэша. */
	endpoint?: string;
}

/** Цена за 1M токенов: вход, выход, чтение и запись кэша промпта. */
export interface Price {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** Идиома от LLM (F4): номера токенов `tokenize` и само выражение. Chrome Translator их не даёт. */
export interface Idiom {
	tokens: number[];
	expr: string;
	meaning: string;
}

/** Почему строка переведена запасным провайдером (F4, этап 9). */
export type FallbackReason = "refusal" | "invalid" | "limit" | "network";

export interface CueTranslation {
	ru: string;
	idioms: Idiom[];
	fallback?: FallbackReason;
	/** Фраза нарезки LLM у автосубтитров: её текст с пунктуацией (этап 11b). */
	en?: string;
}

/** Переведённая пачка: id первой и последней фразы. */
export interface BatchMark {
	range: [string, string];
	status: "done";
}

export interface TranslationHead {
	/** `trackKey:provider:model:promptVersion` (F4) */
	key: string;
	trackKey: string;
	provider: string;
	model: string;
	promptVersion: number;
}

/** Имя или термин серии и как его писать по-русски. */
export interface GlossaryItem {
	en: string;
	ru: string;
	note?: string;
}

/** Пол персонажа: по нему род глаголов в переводе. */
export interface Character {
	name: string;
	gender: "m" | "f" | "unknown";
}

/** Подготовка (F4, шаг 1): один запрос на всю дорожку, дальше уходит в каждую пачку. */
export interface Prep {
	glossary: GlossaryItem[];
	characters: Character[];
	synopsis: string;
}

/** Перевод дорожки (SPEC §5, `translations`). Подготовка есть только у облачных провайдеров. */
export interface TranslationRecord extends TranslationHead, Partial<Prep> {
	byCue: Record<string, CueTranslation>;
	batches: BatchMark[];
}

/** Перевод фразы из пачки; идиомы даёт только LLM. */
export interface BatchItem {
	id: string;
	ru: string;
	idioms?: Idiom[];
	/** Автосубтитры: id — диапазон слов новой фразы, `en` — её текст (этап 11b). */
	en?: string;
}

/**
 * Фраза, которую модель не перевела даже после повтора и деления пачки (F4), или до которой
 * деление не дошло из-за лимита или сети — её переведёт следующий проход.
 */
export interface BatchFailure {
	id: string;
	reason: FallbackReason;
}

/** Ответ на пачку: переводы и фразы, оставшиеся без перевода, с причиной. */
export interface BatchOutcome {
	items: BatchItem[];
	failed?: BatchFailure[];
}

/** Что пачка видит вокруг себя (F4, шаг 2): соседи только для контекста, их не переводим. */
export interface BatchContext {
	before: readonly Cue[];
	after: readonly Cue[];
	prep?: Prep;
	/** Чья пачка: по нему фон пишет токены и цену в `usage`. */
	videoKey?: string;
}

export const CONTEXT_SIZE = 5;

/** До `n` соседей пачки с каждой стороны — по полной дорожке, переведены они или нет. */
export function neighborsOf(
	cues: readonly Cue[],
	batch: readonly Cue[],
	n = CONTEXT_SIZE,
): { before: Cue[]; after: Cue[] } {
	const first = batch[0];
	const last = batch.at(-1);
	// По id: в фоне фразы — копии из сообщения.
	const from = first ? cues.findIndex((c) => c.id === first.id) : -1;
	const to = last ? cues.findIndex((c) => c.id === last.id) : -1;
	if (from < 0 || to < 0) return { before: [], after: [] };
	return {
		before: cues.slice(Math.max(0, from - n), from),
		after: cues.slice(to + 1, to + 1 + n),
	};
}

/**
 * Реплика в сцене (F5 слой 2, F13): соседи — только для контекста. С `term` — значение этого слова
 * в реплике, без него — объяснение всей реплики.
 */
export interface SceneRequest {
	cue: Cue;
	before: readonly Cue[];
	after: readonly Cue[];
	/** Слово как в реплике. */
	term?: string;
	/** Язык реплики (Я4b): по нему пара промптов и ключ кэша; нет — английский. */
	from?: LangCode;
	prep?: Prep;
	/** Чья реплика: по нему фон пишет токены и цену в `usage`. */
	videoKey?: string;
}

/** Реплика мини-чата (27d): вопрос ученика или ответ компаньона. */
export interface ChatTurn {
	role: "user" | "assistant";
	text: string;
}

/**
 * Вопрос в мини-чате по реплике (27d): сцена, слово клика и разговор. Первый ответ компаньона —
 * объяснение слова; последняя реплика — вопрос ученика.
 */
export interface ChatRequest extends SceneRequest {
	turns: ChatTurn[];
	/** Отчёт проверки диктанта (F16): чат идёт о нём, слова клика нет. */
	dictation?: string;
}

/** Значению в сцене — реплика и две соседние (F5), объяснению — ±3 (F13). */
export const LOOKUP_CONTEXT = 1;
export const EXPLAIN_CONTEXT = 3;

/**
 * Язык значений записи перевода (27h, Я4a): хвост ключа — код языка (`:en`, `:de`, у пар по
 * шаблону и `:ru`); хвоста нет — русский, как у прежних `en → ru`.
 */
export function recordLang(record: { key: string }): LangCode {
	const tail = record.key.slice(record.key.lastIndexOf(":") + 1);
	return isLangCode(tail) ? tail : "ru";
}

/**
 * Переводчик реплик на пару «язык дорожки → язык значений» (Я4a): `en → ru` — `base` как есть,
 * `en → en` — с `lang: "en"`, как в 27h; другие пары — шаблоном, со своей версией промпта и языком
 * значений в ключе кэша всегда, даже русским.
 */
export function pairInfo(base: TranslatorInfo, pair: LangPair): TranslatorInfo {
	const { lang: _lang, from: _from, ...rest } = base;
	if (!isTemplatePair(pair))
		return pair.to === "en" ? { ...rest, lang: "en" } : rest;
	return {
		...rest,
		from: pair.from,
		lang: pair.to,
		promptVersion: PAIR_PROMPT_VERSION,
	};
}

/** Модель в ключе кэша: у Custom API — вместе с адресом, у одной модели на разных серверах кэш свой. */
const modelPart = (info: TranslatorInfo) =>
	info.endpoint
		? `${info.model}@${info.endpoint.replace(/^https?:\/\//, "")}`
		: info.model;

export const translationKey = (trackKey: string, info: TranslatorInfo) =>
	`${trackKey}:${info.provider}:${modelPart(info)}:${info.promptVersion}${info.lang ? `:${info.lang}` : ""}`;

export const headOf = (
	trackKey: string,
	info: TranslatorInfo,
): TranslationHead => ({
	key: translationKey(trackKey, info),
	trackKey,
	provider: info.provider,
	model: info.model,
	promptVersion: info.promptVersion,
});

/**
 * Перенос строки в переводе диалога. Модель иногда экранирует его дважды, и в `ru` приходит
 * буквальный «\n» вместо переноса — на плашке он виден текстом (живой Netflix, 12.11.2026).
 */
export const fixBreaks = (ru: string) =>
	ru.replace(/[ \t]*(?:\\+r)?\\+n[ \t]*/g, "\n");

/** Запасной перевод из-за лимита или сети: при следующем открытии переводим заново (F4). */
export const isRetryable = (t: CueTranslation | undefined) =>
	t?.fallback === "limit" || t?.fallback === "network";

/**
 * Фразы, перевода которых в записи ещё нет или он запасной из-за лимита или сети. Фраза
 * автосубтитров, которую заменила нарезка LLM, переведена — даже если раньше ушла в запасной.
 */
export function missingCues(
	cues: readonly Cue[],
	record: TranslationRecord | null,
): Cue[] {
	const covered = coveredByLlm(
		cues,
		llmPhrases(Object.entries(record?.byCue ?? {})),
	);
	return cues.filter((cue) => {
		if (covered.has(cue.id)) return false;
		const t = record?.byCue[cue.id];
		return !t || isRetryable(t);
	});
}

// Пачка — 50 фраз (F4: 40–60).
export const BATCH_SIZE = 50;

/** Слов в средней реплике от людей: столько слов автосубтитров весят как одна реплика. */
export const WORDS_PER_CUE = 6;

/**
 * Вес фразы в репликах: у реплики от людей — 1, у фразы автосубтитров — по числу слов.
 * Эвристические фразы ASR длиннее реплик: пачка и цена считаются в репликах (этап 11).
 */
export const cueWeight = (cue: Cue) => {
	const words = wordCount(cue.id);
	return words === null ? 1 : words / WORDS_PER_CUE;
};

/** Сколько реплик весит дорожка: по этому — оценка цены. */
export const cueUnits = (cues: readonly Cue[]) =>
	cues.reduce((sum, cue) => sum + cueWeight(cue), 0);

/** Пачки по порядку весом до `size`: пачка закрывается, как только набрала свой вес. */
export function batchesOf<T>(
	items: readonly T[],
	size = BATCH_SIZE,
	weight: (item: T) => number = () => 1,
): T[][] {
	const batches: T[][] = [];
	let batch: T[] = [];
	let sum = 0;
	for (const item of items) {
		batch.push(item);
		sum += weight(item);
		if (sum < size) continue;
		batches.push(batch);
		batch = [];
		sum = 0;
	}
	if (batch.length) batches.push(batch);
	return batches;
}

/**
 * Очередь пачек (F4 «Приоритет очереди»): пачка с моментом `atMs` (между пачками — следующая),
 * потом вперёд, потом назад. Индексы в `spans`.
 */
export function queueOrder(
	spans: readonly { startMs: number; endMs: number }[],
	atMs: number,
): number[] {
	let from = spans.findIndex((span) => span.endMs >= atMs);
	if (from < 0) from = spans.length;
	const order: number[] = [];
	for (let i = from; i < spans.length; i++) order.push(i);
	for (let i = from - 1; i >= 0; i--) order.push(i);
	return order;
}

// Токенов на реплику — по живому прогону 7b: 374 реплики, 17 тыс. на входе (с подготовкой,
// блок подготовки из кэша) и 20 тыс. на выходе (с размышлением), ≈ $0,012.
const TOKENS_PER_CUE = { input: 46, output: 54 };

export interface CostEstimate {
	tokens: number;
	/** Нет — цену провайдера расширение не знает (Custom API, 27i): в вопросе только токены. */
	usd?: number;
}

/** Оценка цены перевода дорожки (F4 «Подтверждение»): по числу реплик (`cueUnits`). */
export function estimateCost(
	cueCount: number,
	price: Price | undefined,
): CostEstimate {
	const input = cueCount * TOKENS_PER_CUE.input;
	const output = cueCount * TOKENS_PER_CUE.output;
	if (!price) return { tokens: input + output };
	const usd = (input * price.input + output * price.output) / 1e6;
	return { tokens: input + output, usd };
}

/** «≈ 37 тыс. токенов, ≈ $0,01» — для вопроса о платном переводе. */
export function costText({ tokens, usd }: CostEstimate): string {
	const thousands = Math.max(1, Math.round(tokens / 1000));
	if (usd === undefined) return t("≈ {thousands}K tokens", { thousands });
	const money =
		usd < 0.005 ? t("< $0.01") : `≈ $${localDecimal(usd.toFixed(2))}`;
	return t("≈ {thousands}K tokens, {money}", { thousands, money });
}

/** Перевод в «всегда» (F2): открыт, размыт до наведения или ↑, скрыт до ↑. */
export type Display = "open" | "blur" | "hidden";

/** Что с переводчиком — то же, что `PackState` в `translate-runner`, без прогресса. */
export type PackKind =
	| "checking"
	| "unavailable"
	| "needs-download"
	| "downloading"
	| "ready"
	| "needs-key"
	| "bad-key"
	| "confirm";

export interface TranslationView {
	text: string;
	/** `note` — не перевод, а пояснение: готовится, нужен пакет, недоступен. */
	look: "open" | "blur" | "note";
	/** Подпись запасного перевода: кто перевёл и почему не основной (F4). */
	source?: string;
	/** Перевод готовится: доля переведённых фраз серии, 0…1 — полоса под надписью (этап 27). */
	progress?: number;
}

/**
 * Подсказка у значка запасного перевода: кто перевёл, почему не облачный и что будет дальше —
 * чтобы не казалось, что за этот перевод заплачено (решения 26.10.2026). `cloud` — короткое имя.
 */
export function fallbackLabel(
	reason: FallbackReason,
	cloud = t("the cloud translator"),
): string {
	switch (reason) {
		case "network":
			return t(
				"Free Chrome translation: there was no network. {cloud} will translate it again next time you open the episode.",
				{ cloud },
			);
		case "limit":
			return t(
				"Free Chrome translation: {cloud} hit its request limit. {cloud} will translate it again next time you open the episode.",
				{ cloud },
			);
		case "refusal":
			return t(
				"Free Chrome translation: {cloud} refused to translate this line.",
				{ cloud },
			);
		case "invalid":
			return t(
				"Free Chrome translation: {cloud} answered this line with an error.",
				{ cloud },
			);
	}
}

/**
 * Строка перевода под фразой (F2, F3). «На слух» — только по ↑ при любом способе.
 * «Всегда» — по способу; пояснение вместо перевода — только по ↑, чтобы не висело под каждой строкой.
 * Запасной перевод показывается так же, с подписью.
 */
export function translationView(input: {
	mode: "hear" | "always";
	display: Display;
	reveal: boolean;
	ru: string | undefined;
	pack: PackKind;
	fallback?: FallbackReason;
	/** Чей ключ нужен или не подошёл. */
	vendor?: string;
	/** Провайдер не настроен (Custom API без адреса или модели, 27i). */
	setup?: boolean;
	/** Короткое имя облачного переводчика — для подсказки запасного перевода. */
	cloud?: string;
	/** Доля переведённых фраз серии, 0…1. */
	progress?: number;
	/** Проход по дорожке закончен: фраза без перевода уже не «переводится» (этап 32). */
	settled?: boolean;
}): TranslationView | null {
	const { mode, display, reveal, ru, pack, fallback, progress } = input;
	if (!ru) {
		if (!reveal) return null;
		if (pack === "ready" && input.settled)
			return { text: t("This line wasn’t translated"), look: "note" };
		const view: TranslationView = {
			text: noteFor(pack, input.vendor, input.setup),
			look: "note",
		};
		if (isPreparing(pack) && progress !== undefined)
			view.progress = Math.min(1, Math.max(0, progress));
		return view;
	}
	const source = fallback
		? { source: fallbackLabel(fallback, input.cloud) }
		: {};
	if (reveal) return { text: ru, look: "open", ...source };
	if (mode === "hear" || display === "hidden") return null;
	return { text: ru, look: display, ...source };
}

// Перевод идёт, просто до этой фразы ещё не дошёл.
const isPreparing = (pack: PackKind) =>
	pack === "checking" || pack === "ready" || pack === "downloading";

// Пояснения — теми же строками, что меню кнопки (`packText`) и панель «Серия» (`episode-status`).
function noteFor(pack: PackKind, vendor?: string, setup?: boolean): string {
	switch (pack) {
		case "unavailable":
			return t("Translation is unavailable in this browser");
		case "needs-download":
			return capitalized(
				t(
					"language pack needed{pair} — press the Words EX button in the player",
					{ pair: "" },
				),
			);
		case "needs-key":
			return setup
				? t("Translation: set up {vendor} in Settings", {
						vendor: vendor ?? t("the provider|setup"),
					})
				: t("Translation: {vendor} key needed in Settings", {
						vendor: vendor ?? t("provider|key"),
					});
		case "bad-key":
			return t("Translation: the {vendor} key didn’t work", {
				vendor: vendor ?? t("provider|key"),
			});
		case "confirm":
			return t("Answer the Words EX question about translation");
		default:
			return t("Translating…");
	}
}

/** В панели строка идёт после подписи — со строчной; под репликой она отдельная. */
const capitalized = (text: string) =>
	text.charAt(0).toLocaleUpperCase(uiLang.value) + text.slice(1);
