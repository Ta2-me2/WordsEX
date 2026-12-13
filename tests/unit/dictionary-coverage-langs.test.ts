// Замер покрытия словарей языков (Я5) на дорожках Я0a: какая доля слов реплик находит статью и
// русские слова. Не идёт в `npm run check`: дорожки — чужие субтитры в ~/.words-ex/cache/lang-spike/.
// DICT_COVERAGE=1 npx vitest run tests/unit/dictionary-coverage-langs.test.ts
// DICT_DIR=<папка> — замерить пробные словари вместо `public/dictionaries`.
// Поиск — как в попапе: `lookup` по языку (Я5b) и свои переводы служебных слов (`functionWord`).
import { readdirSync, readFileSync } from "node:fs";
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
import {
	bundleReader,
	type DictBundle,
	langKey,
	lookup,
} from "../../src/core/dictionary";
import { functionWord } from "../../src/core/function-words";
import type { LangCode } from "../../src/core/languages";

const LANGS: LangCode[] = ["de", "es", "fr", "it"];
const DIR = process.env.DICT_DIR ?? "public/dictionaries";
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
			const reader = bundleReader(bundle);
			const own = (w: string) => functionWord(langKey(lang, w), lang);
			const has = async (w: string) =>
				!!own(w) || (await lookup(reader, w, lang)).length > 0;
			const hasRu = async (w: string) =>
				!!own(w) ||
				(await lookup(reader, w, lang)).some((e) =>
					e.senses.some((s) => s.ru.length > 0),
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

// Я9b: японский, китайский, тайский — на дорожках из Dia (13.12.2026) в
// ~/.words-ex/cache/lang-spike/cjk/: файл ролика `{ videoId, title, tracks }` или несколько роликов
// по id. Ключ дорожки — `zh-Hans.human`, `ja.asr`; язык — до первого `-` или `.`.
const CJK: LangCode[] = ["ja", "zh", "th"];
it.runIf(process.env.DICT_COVERAGE)(
	"покрытие словарей ja, zh, th на дорожках Я9b",
	async () => {
		const dir = join(homedir(), ".words-ex/cache/lang-spike/cjk");
		const videos = new Map<string, Record<string, unknown>>();
		for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
			const data = JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<
				string,
				unknown
			>;
			const list = ("tracks" in data ? [data] : Object.values(data)) as {
				videoId: string;
				tracks: Record<string, unknown>;
			}[];
			for (const v of list) videos.set(v.videoId, v.tracks);
		}
		const lines: string[] = [];
		const totals = new Map<LangCode, { found: Coverage; ru: Coverage }>();
		for (const lang of CJK) {
			const bundle = JSON.parse(
				gunzipSync(readFileSync(join(DIR, `${lang}.json.gz`))).toString(),
			) as DictBundle;
			const reader = bundleReader(bundle);
			const own = (w: string) => functionWord(langKey(lang, w), lang);
			const has = async (w: string) =>
				!!own(w) || (await lookup(reader, w, lang)).length > 0;
			const hasRu = async (w: string) =>
				!!own(w) ||
				(await lookup(reader, w, lang)).some((e) =>
					e.senses.some((s) => s.ru.length > 0),
				);
			const counts: Map<string, number>[] = [];
			for (const [id, tracks] of videos)
				for (const [key, json] of Object.entries(tracks)) {
					if (key.split(/[-.]/)[0] !== lang || !json) continue;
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
						`| ${key} (${id}) | ${found.tokens} | ${percent(found.found, found.tokens)} | ${percent(ru.found, ru.tokens)} |`,
					);
				}
			const merged = mergeCounts(counts);
			const found = await coverage(merged, has);
			const ru = await coverage(merged, hasRu);
			totals.set(lang, { found, ru });
			lines.push(
				`| **${lang}, итого** | ${found.tokens} | ${percent(found.found, found.tokens)} | ${percent(ru.found, ru.tokens)} |`,
				`  мимо: ${found.missing
					.slice(0, 40)
					.map(([w, n]) => `${w} ${n}`)
					.join(", ")}`,
				`  без русского: ${ru.missing
					.filter(([w]) => !found.missing.some(([m]) => m === w))
					.slice(0, 40)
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
		for (const lang of ["ja", "zh"] as const) {
			const t = totals.get(lang);
			if (!t) throw new Error(`нет дорожек ${lang}`);
			expect(t.found.found / t.found.tokens, lang).toBeGreaterThanOrEqual(0.9);
		}
	},
	120_000,
);
