// Спайк Я0: сводки замеров Chrome Translator и LanguageDetector. Чистая логика, без браузера.

/** 31 язык Words (`LanguageCatalog.codes` в ../Words). */
export const WORDS_LANGS = [
	"ar",
	"cs",
	"da",
	"de",
	"el",
	"en",
	"es",
	"fi",
	"fr",
	"he",
	"hi",
	"hr",
	"hu",
	"id",
	"it",
	"ja",
	"ka",
	"kk",
	"ko",
	"nb",
	"nl",
	"pl",
	"pt",
	"ro",
	"ru",
	"sv",
	"th",
	"tr",
	"uk",
	"vi",
	"zh",
] as const;

/** Код для Chrome: норвежский букмол Chrome знает как `no`, а `nb` — «unavailable» (Я0a). */
export const chromeCode = (code: string) => (code === "nb" ? "no" : code);

/** Все упорядоченные пары без диагонали: 31 × 30 = 930. */
export function allPairs(langs: readonly string[] = WORDS_LANGS) {
	const pairs: [string, string][] = [];
	for (const source of langs)
		for (const target of langs)
			if (source !== target) pairs.push([source, target]);
	return pairs;
}

export interface PairResult {
	source: string;
	target: string;
	availability: string;
}

export interface MatrixSummary {
	total: number;
	counts: Record<string, number>;
	/** Языки, у которых недоступна каждая пара в обе стороны. */
	deadLangs: string[];
	/** Недоступные пары, где ни один язык не «мёртвый». */
	otherUnavailable: string[];
	/** Пары, где туда и обратно отвечают по-разному. */
	asymmetric: string[];
}

export function summarizeMatrix(results: readonly PairResult[]): MatrixSummary {
	const counts: Record<string, number> = {};
	const by = new Map<string, string>();
	const langs = new Set<string>();
	for (const r of results) {
		counts[r.availability] = (counts[r.availability] ?? 0) + 1;
		by.set(`${r.source}>${r.target}`, r.availability);
		langs.add(r.source);
		langs.add(r.target);
	}
	const unavailable = (a: string | undefined) => a === "unavailable";
	const deadLangs = [...langs].filter((lang) =>
		results
			.filter((r) => r.source === lang || r.target === lang)
			.every((r) => unavailable(r.availability)),
	);
	const dead = new Set(deadLangs);
	const otherUnavailable = results
		.filter(
			(r) =>
				unavailable(r.availability) &&
				!dead.has(r.source) &&
				!dead.has(r.target),
		)
		.map((r) => `${r.source}>${r.target}`);
	const asymmetric = results
		.filter((r) => r.source < r.target)
		.filter((r) => {
			const back = by.get(`${r.target}>${r.source}`);
			return back !== undefined && back !== r.availability;
		})
		.map((r) => `${r.source}<>${r.target}`);
	return {
		total: results.length,
		counts,
		deadLangs: deadLangs.sort(),
		otherUnavailable,
		asymmetric,
	};
}

export interface DetectorSample {
	expected: string;
	/** Первый ответ детектора; `und` или пусто — не узнал. */
	detected: string;
	confidence: number;
	/** Слов в реплике. */
	words: number;
}

export interface Bucket {
	name: string;
	n: number;
	/** Доля верных среди уверенных ответов. */
	right: number;
	/** Доля ответов ниже порога уверенности («не знаю»). */
	unsure: number;
	/** Доля уверенных, но неверных: это опасно, остальное — запасное правило. */
	wrong: number;
}

const BUCKETS = [
	["1–3 слова", 1, 3],
	["4–7 слов", 4, 7],
	["8+ слов", 8, Number.POSITIVE_INFINITY],
] as const;

const share = (part: number, total: number) => (total ? part / total : 0);

/** Точность по корзинам длины; ответ ниже `threshold` — «не знаю». */
export function detectorStats(
	samples: readonly DetectorSample[],
	threshold: number,
): Bucket[] {
	return BUCKETS.map(([name, min, max]) => {
		const inside = samples.filter((s) => s.words >= min && s.words <= max);
		const sure = inside.filter(
			(s) => s.confidence >= threshold && s.detected && s.detected !== "und",
		);
		const right = sure.filter(
			(s) =>
				chromeCode(s.detected.split("-")[0] ?? "") === chromeCode(s.expected),
		).length;
		return {
			name,
			n: inside.length,
			right: share(right, inside.length),
			unsure: share(inside.length - sure.length, inside.length),
			wrong: share(sure.length - right, inside.length),
		};
	});
}
