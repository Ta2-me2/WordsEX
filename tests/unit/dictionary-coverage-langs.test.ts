// Замер покрытия словарей языков (Я5) на дорожках Я0a: какая доля слов реплик находит статью и
// русские слова. Не идёт в `npm run check`: дорожки — чужие субтитры в ~/.words-ex/cache/lang-spike/.
// DICT_COVERAGE=1 npx vitest run tests/unit/dictionary-coverage-langs.test.ts
// DICT_DIR=<папка> — замерить пробные словари вместо `public/dictionaries`.
// Я5a — простой поиск (ключ, форма, элизия fr/it, как прототип Я0b); Я5b — настоящий `lookup`.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import {
	parseAsrJson3,
	parseJson3,
} from "../../src/adapters/platforms/youtube/json3";
import { segmentWords } from "../../src/core/asr";
import { cleanCues } from "../../src/core/clean";
import {
	type Coverage,
	coverage,
	mergeCounts,
	percent,
	wordCounts,
} from "../../src/core/coverage";
import { type DictBundle, langKey } from "../../src/core/dictionary";
import type { LangCode } from "../../src/core/languages";

const LANGS: LangCode[] = ["de", "es", "fr", "it"];
const DIR = process.env.DICT_DIR ?? "public/dictionaries";
const ELISION = new Set<LangCode>(["fr", "it"]);
const ELIDED = /^\p{L}{1,6}'(\p{L}.*)$/u;

/** Леммы слова: само, его форма, у fr и it — ещё и без элизии (`l'homme` → homme). */
function lemmasOf(bundle: DictBundle, word: string, lang: LangCode): string[] {
	const key = langKey(lang, word);
	const keys = [key];
	const rest = ELISION.has(lang) ? key.match(ELIDED)?.[1] : undefined;
	if (rest) keys.push(rest);
	for (const k of keys) {
		const found = [
			...(Object.hasOwn(bundle.lemmas, k) ? [k] : []),
			...(Object.hasOwn(bundle.forms, k) ? (bundle.forms[k] ?? []) : []),
		];
		if (found.length) return found;
	}
	return [];
}

it.runIf(process.env.DICT_COVERAGE)(
	"покрытие словарей de, es, fr, it на дорожках Я0a",
	async () => {
		const all = JSON.parse(
			readFileSync(
				join(homedir(), ".words-ex/cache/lang-spike/subtitles.json"),
				"utf8",
			),
		) as Record<string, { tracks: Record<string, unknown> }>;
		const lines: string[] = [];
		const totals = new Map<LangCode, { found: Coverage; ru: Coverage }>();
		for (const lang of LANGS) {
			const bundle = JSON.parse(
				gunzipSync(readFileSync(join(DIR, `${lang}.json.gz`))).toString(),
			) as DictBundle;
			const has = async (w: string) => lemmasOf(bundle, w, lang).length > 0;
			const hasRu = async (w: string) =>
				lemmasOf(bundle, w, lang).some(
					(l) => (bundle.lemmas[l]?.senses[0]?.ru.length ?? 0) > 0,
				);
			const counts: Map<string, number>[] = [];
			for (const [id, video] of Object.entries(all))
				for (const [key, json] of Object.entries(video.tracks)) {
					if (!key.startsWith(`${lang}.`)) continue;
					const c = wordCounts(
						cleanCues(
							key.endsWith(".asr")
								? segmentWords(parseAsrJson3(json))
								: parseJson3(json),
						),
					);
					counts.push(c);
					const found = await coverage(c, has);
					const ru = await coverage(c, hasRu);
					lines.push(
						`| ${lang} ${key.endsWith(".asr") ? "ASR" : "люди"} (${id}) | ${found.tokens} | ${percent(found.found, found.tokens)} | ${percent(ru.found, ru.tokens)} |`,
					);
				}
			const merged = mergeCounts(counts);
			const found = await coverage(merged, has);
			const ru = await coverage(merged, hasRu);
			totals.set(lang, { found, ru });
			lines.push(
				`| **${lang}, итого** | ${found.tokens} | ${percent(found.found, found.tokens)} | ${percent(ru.found, ru.tokens)} |`,
				`  мимо: ${found.missing
					.slice(0, 30)
					.map(([w, n]) => `${w} ${n}`)
					.join(", ")}`,
				`  без русского: ${ru.missing
					.filter(([w]) => !found.missing.some(([m]) => m === w))
					.slice(0, 30)
					.map(([w, n]) => `${w} ${n}`)
					.join(", ")}`,
			);
		}
		console.info(
			[
				"| Дорожка | Слов | Найдено | С русским |",
				"|---|---|---|---|",
				...lines,
			].join("\n"),
		);
		for (const [lang, { found, ru }] of totals) {
			expect(found.found / found.tokens, lang).toBeGreaterThanOrEqual(0.95);
			expect(ru.found / ru.tokens, lang).toBeGreaterThanOrEqual(0.92);
		}
	},
	120_000,
);
