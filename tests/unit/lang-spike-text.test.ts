// Спайк Я0: что говорит нынешнее правило «язык по тексту» (`langFromText`) на дорожках de/es/fr/it/en,
// снятых в Dia (Я0a). Не тест: замер. LANG_SPIKE=1 npx vitest run tests/unit/lang-spike-text.test.ts
// Файл ~/.words-ex/cache/lang-spike/subtitles.json в репозиторий не попадает: чужие субтитры.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { it } from "vitest";
import {
	parseAsrJson3,
	parseJson3,
} from "../../src/adapters/platforms/youtube/json3";
import { segmentWords } from "../../src/core/asr";
import { cleanCues } from "../../src/core/clean";
import { coverage, percent, wordCounts } from "../../src/core/coverage";
import { langFromText } from "../../src/core/track-choice";
import {
	bundleHas,
	type ProtoBundle,
	protoHas,
	protoHasRu,
} from "../../tools/lang-spike/kaikki-summary";

it.runIf(process.env.LANG_SPIKE)("язык по тексту на дорожках Я0a", () => {
	const file = join(homedir(), ".words-ex/cache/lang-spike/subtitles.json");
	const all = JSON.parse(readFileSync(file, "utf8")) as Record<
		string,
		{ tracks: Record<string, unknown> }
	>;
	for (const [id, video] of Object.entries(all))
		for (const [key, json] of Object.entries(video.tracks)) {
			const cues = key.endsWith(".asr")
				? segmentWords(parseAsrJson3(json))
				: parseJson3(json);
			console.info(
				`${id} ${key}: реплик ${cues.length}, по тексту ${langFromText(cues) ?? "—"}`,
			);
		}
});

// Покрытие прототипов словарей (Я0b) на тех же дорожках: английское, русское и родное издания
// Викисловаря, поиск как в попапе и с отрезанной элизией. Прототипы — `tools/lang-spike/kaikki.ts`.
it.runIf(process.env.LANG_SPIKE)(
	"покрытие прототипов на дорожках Я0a",
	async () => {
		const root = join(homedir(), ".words-ex/cache/lang-spike");
		const all = JSON.parse(
			readFileSync(join(root, "subtitles.json"), "utf8"),
		) as Record<string, { tracks: Record<string, unknown> }>;
		const load = (edition: string, lang: string): ProtoBundle | null => {
			const file = join(root, edition, `${lang}.json.gz`);
			return existsSync(file)
				? (JSON.parse(gunzipSync(readFileSync(file)).toString()) as ProtoBundle)
				: null;
		};
		for (const [id, video] of Object.entries(all))
			for (const [key, json] of Object.entries(video.tracks)) {
				const lang = key.split(/[.-]/)[0] ?? "";
				const cues = cleanCues(
					key.endsWith(".asr")
						? segmentWords(parseAsrJson3(json))
						: parseJson3(json),
				);
				const counts = wordCounts(cues);
				const row: string[] = [
					`${id} ${key}: слов ${[...counts.values()].reduce((a, b) => a + b, 0)}`,
				];
				let missing: string[] = [];
				for (const edition of ["kaikki", "kaikki-ru", `kaikki-${lang}`]) {
					const bundle = load(edition, lang);
					if (!bundle || (edition === `kaikki-${lang}` && lang === "ru"))
						continue;
					const plain = await coverage(counts, async (w) =>
						bundleHas(bundle, w),
					);
					const elided = await coverage(counts, async (w) =>
						protoHas(bundle, w, lang),
					);
					row.push(
						`${edition} ${percent(plain.found, plain.tokens)} / с элизией ${percent(elided.found, elided.tokens)} (разных ${percent(elided.wordsFound, elided.words)})`,
					);
					if (edition === "kaikki") {
						const ru = await coverage(counts, async (w) =>
							protoHasRu(bundle, w, lang),
						);
						row.push(`с русским через en ${percent(ru.found, ru.tokens)}`);
						missing = elided.missing.slice(0, 15).map(([w, n]) => `${w} ${n}`);
					}
				}
				console.info(`${row.join("; ")}\n  мимо: ${missing.join(", ")}`);
			}
	},
	120_000,
);
