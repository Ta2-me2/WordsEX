import { type AsrWord, llmPhrases, phrasesOf, wordRange } from "./asr";
import type { Cue } from "./cues";
import type {
	CueTranslation,
	FallbackReason,
	Price,
	TranslationRecord,
} from "./translation";
import type { UsageRow } from "./usage";

// Слепое сравнение облачных провайдеров (этап 12, SPEC §6 «LLM»): переводы одной дорожки
// из кэша двух провайдеров, выборка пар, счёт голосов, отказы и цена × 60 серий.

/** Дорожка для сравнения: очищенные фразы и поток слов автосубтитров. */
export interface CompareTrack {
	cues: readonly Cue[];
	words?: readonly AsrWord[];
}

/** Единица сравнения: реплика или блок фраз, у которого границы совпали у обоих. */
export interface CompareUnit {
	id: string;
	en: string;
	a: string;
	b: string;
	/** Идиомы есть хоть у одного: такие идут в половину выборки. */
	idioms: boolean;
	before?: string;
	after?: string;
}

export interface Pairing {
	units: CompareUnit[];
	/** Без перевода или с запасным хоть у одного — в пары не идут. */
	excluded: number;
}

/** Фразы, которые видит зритель с этим переводом: у автосубтитров — нарезка LLM поверх эвристики. */
export function visibleCues(
	track: CompareTrack,
	record: TranslationRecord,
): Cue[] {
	if (!track.words) return [...track.cues];
	return phrasesOf(
		track.cues,
		track.words,
		llmPhrases(Object.entries(record.byCue)),
	);
}

const real = (t: CueTranslation | undefined): t is CueTranslation =>
	!!t && !t.fallback && !!t.ru.trim();

interface Draft {
	id: string;
	en: string;
	a: CueTranslation[] | null;
	b: CueTranslation[] | null;
}

/**
 * Пары по двум переводам одной дорожки. У реплик от людей id общие. У автосубтитров нарезка LLM
 * своя у каждого: соседние фразы склеиваются в блок, пока конец блока не совпадёт у обоих.
 */
export function pairUnits(
	track: CompareTrack,
	a: TranslationRecord,
	b: TranslationRecord,
): Pairing {
	const drafts = track.words
		? asrDrafts(track.words, visibleCues(track, a), visibleCues(track, b), a, b)
		: track.cues.map((cue) => {
				const ta = a.byCue[cue.id];
				const tb = b.byCue[cue.id];
				return {
					id: cue.id,
					en: cue.text,
					a: real(ta) ? [ta] : null,
					b: real(tb) ? [tb] : null,
				};
			});
	const units: CompareUnit[] = [];
	let excluded = 0;
	drafts.forEach((d, i) => {
		if (!d.a || !d.b) {
			excluded++;
			return;
		}
		const before = drafts[i - 1]?.en;
		const after = drafts[i + 1]?.en;
		units.push({
			id: d.id,
			en: d.en,
			a: d.a.map((t) => t.ru).join(" "),
			b: d.b.map((t) => t.ru).join(" "),
			idioms: [...d.a, ...d.b].some((t) => t.idioms.length > 0),
			...(before !== undefined && { before }),
			...(after !== undefined && { after }),
		});
	});
	return { units, excluded };
}

function asrDrafts(
	words: readonly AsrWord[],
	phrasesA: readonly Cue[],
	phrasesB: readonly Cue[],
	a: TranslationRecord,
	b: TranslationRecord,
): Draft[] {
	const out: Draft[] = [];
	const side = (list: readonly Cue[], record: TranslationRecord) => {
		const ts = list.map((cue) => record.byCue[cue.id]);
		return ts.every(real) ? ts : null;
	};
	let i = 0;
	let j = 0;
	while (i < phrasesA.length && j < phrasesB.length) {
		const blockA = [phrasesA[i++] as Cue];
		const blockB = [phrasesB[j++] as Cue];
		let endA = wordRange(blockA[0]?.id ?? "")?.[1] ?? -1;
		let endB = wordRange(blockB[0]?.id ?? "")?.[1] ?? -1;
		while (endA !== endB) {
			const next = endA < endB ? phrasesA[i++] : phrasesB[j++];
			if (!next) break;
			const end = wordRange(next.id)?.[1] ?? -1;
			if (endA < endB) {
				blockA.push(next);
				endA = end;
			} else {
				blockB.push(next);
				endB = end;
			}
		}
		if (endA !== endB) break;
		const from = wordRange(blockA[0]?.id ?? "")?.[0] ?? 0;
		out.push({
			id: `${from}-${endA}`,
			en: words
				.slice(from, endA + 1)
				.map((w) => w.text)
				.join(" "),
			a: side(blockA, a),
			b: side(blockB, b),
		});
	}
	return out;
}

/** Генератор по зерну (mulberry32): выборка и стороны те же после перезагрузки страницы. */
export function random(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
}

/** Зерно из строки: у каждой дорожки своя выборка при одном общем зерне. */
export function seedOf(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++)
		h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	return h >>> 0;
}

function shuffled<T>(list: readonly T[], next: () => number): T[] {
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		const k = Math.floor(next() * (i + 1));
		[out[i], out[k]] = [out[k] as T, out[i] as T];
	}
	return out;
}

export const SAMPLE_SIZE = 25;

/** Пара на экране: `flip` — перевод B стоит слева, под «А». */
export interface Sampled {
	unit: CompareUnit;
	flip: boolean;
}

/**
 * Выборка (решение 27.10.2026): половина — единицы с идиомами, остальное — случайные. Идиом
 * мало — добираем случайными. Порядок перемешан, сторона у каждой пары — по зерну.
 */
export function sampleUnits(
	units: readonly CompareUnit[],
	seed: number,
	n = SAMPLE_SIZE,
): Sampled[] {
	const next = random(seed);
	const withIdioms = shuffled(
		units.filter((u) => u.idioms),
		next,
	).slice(0, Math.ceil(n / 2));
	const taken = new Set(withIdioms);
	const rest = shuffled(
		units.filter((u) => !taken.has(u)),
		next,
	).slice(0, n - withIdioms.length);
	return shuffled([...withIdioms, ...rest], next).map((unit) => ({
		unit,
		flip: next() < 0.5,
	}));
}

/** Голос за пару: левый лучше, правый лучше, одинаково, оба плохо. */
export type Vote = "left" | "right" | "same" | "bad";

export const isVote = (v: unknown): v is Vote =>
	v === "left" || v === "right" || v === "same" || v === "bad";

/** Счёт: `a` и `b` — победы провайдеров, не сторон экрана. */
export interface Score {
	a: number;
	b: number;
	same: number;
	bad: number;
}

export const emptyScore = (): Score => ({ a: 0, b: 0, same: 0, bad: 0 });

/** Голоса → счёт провайдеров: левый при `flip` — это B. Пары без голоса не считаются. */
export function tally(
	items: readonly { flip: boolean; vote?: Vote | undefined }[],
): Score {
	const score = emptyScore();
	for (const { flip, vote } of items) {
		if (vote === "same" || vote === "bad") score[vote]++;
		else if (vote) score[(vote === "left") !== flip ? "a" : "b"]++;
	}
	return score;
}

export const addScores = (scores: readonly Score[]): Score =>
	scores.reduce(
		(sum, s) => ({
			a: sum.a + s.a,
			b: sum.b + s.b,
			same: sum.same + s.same,
			bad: sum.bad + s.bad,
		}),
		emptyScore(),
	);

/** Отказы провайдера на дорожке (§7 п. 9): по причинам запасного и без перевода. */
export interface RefusalStats {
	total: number;
	refusal: number;
	invalid: number;
	limit: number;
	network: number;
	missing: number;
}

/** По фразам, которые видит зритель с этим переводом. */
export function refusalStats(
	track: CompareTrack,
	record: TranslationRecord,
): RefusalStats {
	const stats: RefusalStats = {
		total: 0,
		refusal: 0,
		invalid: 0,
		limit: 0,
		network: 0,
		missing: 0,
	};
	for (const cue of visibleCues(track, record)) {
		stats.total++;
		const t = record.byCue[cue.id];
		if (!t) stats.missing++;
		else if (t.fallback) stats[t.fallback satisfies FallbackReason]++;
	}
	return stats;
}

/** Доля отказов: отказ модели и невалидный ответ — то, что модель не перевела сама. */
export const refusalRate = (s: RefusalStats) =>
	s.total ? (s.refusal + s.invalid) / s.total : 0;

/** Серий в месяц и потолок цены (SPEC §8 «Стоимость»). */
export const EPISODES_PER_MONTH = 60;
export const BUDGET_USD = 7;

export interface CostReport {
	requests: number;
	tokensIn: number;
	tokensOut: number;
	usd: number;
	month: number;
	withinBudget: boolean;
}

/**
 * Цена серии по строкам `usage` одного провайдера. С `price` — пересчёт по токенам: у
 * бесплатного Gemini `costUsd` 0, а считать надо по платной цене. Весь вход — по цене обычного
 * (кэш промпта на бесплатном тарифе 0): оценка сверху.
 */
export function costPer60(
	rows: readonly UsageRow[],
	price?: Price,
): CostReport {
	let tokensIn = 0;
	let tokensOut = 0;
	let usd = 0;
	for (const row of rows) {
		tokensIn += row.tokensIn;
		tokensOut += row.tokensOut;
		usd += price
			? (row.tokensIn * price.input + row.tokensOut * price.output) / 1e6
			: row.costUsd;
	}
	const month = usd * EPISODES_PER_MONTH;
	return {
		requests: rows.length,
		tokensIn,
		tokensOut,
		usd,
		month,
		withinBudget: month <= BUDGET_USD,
	};
}

/** Последняя версия промпта провайдера; при равной — запись, где переведено больше. */
export function pickRecord(
	records: readonly TranslationRecord[],
	provider: string,
): TranslationRecord | null {
	let best: TranslationRecord | null = null;
	for (const r of records) {
		if (r.provider !== provider) continue;
		if (
			!best ||
			r.promptVersion > best.promptVersion ||
			(r.promptVersion === best.promptVersion &&
				Object.keys(r.byCue).length > Object.keys(best.byCue).length)
		)
			best = r;
	}
	return best;
}

export interface SideReport {
	label: string;
	refusals: RefusalStats;
	cost: CostReport;
}

export interface EpisodeReport {
	title: string;
	score: Score;
	a: SideReport;
	b: SideReport;
}

const usd = (v: number) => `$${v.toFixed(3)}`;
const thousands = (v: number) => `${(v / 1000).toFixed(1)} тыс.`;
const percent = (v: number) => `${(v * 100).toFixed(1)}%`;

function sideLine(s: SideReport): string {
	const r = s.refusals;
	return (
		`${s.label}: отказ ${r.refusal}, невалидно ${r.invalid}, лимит ${r.limit}, сеть ${r.network}, ` +
		`без перевода ${r.missing} из ${r.total} (${percent(refusalRate(r))}); ` +
		`${s.cost.requests} запросов, вход ${thousands(s.cost.tokensIn)}, выход ${thousands(s.cost.tokensOut)}, ` +
		`${usd(s.cost.usd)} за серию, × ${EPISODES_PER_MONTH} — ${usd(s.cost.month)}` +
		(s.cost.withinBudget ? "" : ` (дороже $${BUDGET_USD})`)
	);
}

/** Итог для «Итогов спайков» ROADMAP. */
export function summaryMarkdown(episodes: readonly EpisodeReport[]): string {
	const first = episodes[0];
	if (!first) return "";
	const scoreLine = (s: Score) =>
		`${first.a.label} — ${s.a}, ${first.b.label} — ${s.b}, одинаково — ${s.same}, оба плохо — ${s.bad}`;
	const lines = episodes.flatMap((e) => [
		`- **${e.title}.** Счёт: ${scoreLine(e.score)}.`,
		`  - ${sideLine(e.a)}.`,
		`  - ${sideLine(e.b)}.`,
	]);
	const total = addScores(episodes.map((e) => e.score));
	const mean = (pick: (e: EpisodeReport) => number) =>
		(episodes.reduce((sum, e) => sum + pick(e), 0) / episodes.length) *
		EPISODES_PER_MONTH;
	lines.push(
		`- **Всего.** ${scoreLine(total)}. Средняя серия × ${EPISODES_PER_MONTH}: ` +
			`${first.a.label} — ${usd(mean((e) => e.a.cost.usd))}, ${first.b.label} — ${usd(mean((e) => e.b.cost.usd))}.`,
	);
	return lines.join("\n");
}
