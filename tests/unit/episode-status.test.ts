import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import { CLAUDE_INFO } from "../../src/adapters/translators/anthropic";
import {
	costLine,
	type EpisodeLang,
	type EpisodeStatus,
	missingText,
	originalText,
	type Subtitles,
	subtitlesText,
	translationText,
	videoTitle,
	watchEpisode,
} from "../../src/core/episode-status";
import { uiLang } from "../../src/core/i18n";
import type { PackState } from "../../src/core/translate-runner";
import type { CueTranslation } from "../../src/core/translation";
import { costOf, sumUsage } from "../../src/core/usage";

// Здесь проверяются русские надписи; английские — в i18n.test.ts.
uiLang.value = "ru";

const track: Subtitles = {
	kind: "track",
	videoKey: "netflix:1",
	trackKey: "netflix:1:en.human",
	cues: 374,
};
const status = (over: Partial<EpisodeStatus> = {}): EpisodeStatus => ({
	enabled: true,
	subtitles: track,
	translation: { kind: "ready", by: "Claude Haiku 5.5" },
	translated: 120,
	fallback: 0,
	...over,
});

describe("панель «Серия»: субтитры", () => {
	it("выключено, ищем, нет, дорожка", () => {
		expect(subtitlesText(status({ enabled: false }))).toBe(
			"Words EX выключен на этой вкладке",
		);
		expect(subtitlesText(status({ subtitles: { kind: "waiting" } }))).toBe(
			"ищем субтитры…",
		);
		expect(subtitlesText(status({ subtitles: { kind: "none" } }))).toBe(
			"субтитров нет",
		);
		expect(subtitlesText(status({ subtitles: { kind: "broken" } }))).toBe(
			"субтитры недоступны, обновите расширение",
		);
		expect(subtitlesText(status())).toBe("374 фразы, en.human");
		expect(subtitlesText(status({ subtitles: { ...track, cues: 5 } }))).toBe(
			"5 фраз, en.human",
		);
		expect(subtitlesText(status({ subtitles: { ...track, cues: 21 } }))).toBe(
			"21 фраза, en.human",
		);
	});
});

describe("панель «Серия»: перевод", () => {
	const text = (translation: PackState, translated = 120) =>
		translationText(status({ translation, translated }));

	it("кто переводит и сколько готово", () => {
		expect(text({ kind: "ready", by: "Claude Haiku 5.5" })).toBe(
			"Claude Haiku 5.5: 120 из 374",
		);
		expect(text({ kind: "ready" }, 374)).toBe("Chrome: 374 из 374 — готово");
		expect(
			translationText(
				status({
					translation: { kind: "ready", by: "Claude Haiku 5.5" },
					translated: 374,
					fallback: 12,
				}),
			),
		).toBe("Claude Haiku 5.5: 374 из 374 — готово, из них запасной Chrome: 12");
	});

	it("ждёт ответа — с оценкой", () => {
		expect(
			text({
				kind: "confirm",
				by: "Claude Haiku 5.5",
				cost: { tokens: 37_400, usd: 0.0118 },
			}),
		).toBe("ждёт ответа: Claude Haiku 5.5, ≈ 37 тыс. токенов, ≈ $0,01");
	});

	it("почему не переводит", () => {
		expect(text({ kind: "needs-key", vendor: "Anthropic" })).toBe(
			"нужен ключ Anthropic во вкладке «Настройки»",
		);
		expect(text({ kind: "bad-key", vendor: "Gemini" })).toBe(
			"ключ Gemini не подошёл",
		);
		expect(text({ kind: "downloading", progress: 0.42 })).toBe(
			"качается языковой пакет, 42 %",
		);
	});

	// Я3: пара Chrome, размер пакетов, пара, которую Chrome не переводит.
	it("пакет пары: название пары и сколько докачать", () => {
		expect(
			text({
				kind: "needs-download",
				pair: { from: "de", to: "ru" },
				mb: 160,
			}),
		).toBe(
			"нужен языковой пакет (Немецкий → Русский, ~160 МБ) — нажмите кнопку Words EX в плеере",
		);
		expect(
			text({ kind: "needs-download", pair: { from: "de", to: "en" } }),
		).toBe(
			"нужен языковой пакет (Немецкий → Английский) — нажмите кнопку Words EX в плеере",
		);
	});

	it("Chrome не переводит пару — честно «нужен ключ» с её названием", () => {
		expect(
			text({
				kind: "needs-key",
				vendor: "Gemini",
				pair: { from: "ka", to: "ru" },
			}),
		).toBe(
			"Chrome не переводит Грузинский → Русский — нужен ключ Gemini во вкладке «Настройки»",
		);
	});

	it("облачный выбран, а немецкий переводит Chrome — видно, что облачный позже", () => {
		expect(
			text({ kind: "ready", cloudLater: { lang: "de", by: "Claude" } }),
		).toBe(
			"Chrome: 120 из 374 (Claude для языка «Немецкий» — в следующих версиях)",
		);
	});

	it("выключено или нет дорожки — строки перевода нет", () => {
		expect(translationText(status({ enabled: false }))).toBeNull();
		expect(translationText(status({ subtitles: { kind: "none" } }))).toBeNull();
	});
});

describe("цена серии", () => {
	it("costOf — вход, выход и кэш по ценам Haiku 5.5", () => {
		const price = CLAUDE_INFO.price;
		if (!price) throw new Error("нет цены");
		expect(
			costOf(
				{ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 },
				price,
			),
		).toBeCloseTo(0.1);
		expect(
			costOf(
				{ input: 2000, output: 3000, cacheRead: 7000, cacheWrite: 7000 },
				price,
			),
		).toBeCloseTo((2000 * 0.1 + 3000 * 0.5 + 7000 * 0.01 + 7000 * 0.125) / 1e6);
	});

	it("строка в панели: запросы, токены, доллары до 4 знаков", () => {
		const total = sumUsage([
			{
				videoKey: "v",
				kind: "prepare",
				provider: "anthropic",
				model: "m",
				tokensIn: 7200,
				tokensOut: 900,
				costUsd: 0.0012,
				at: 1,
			},
			{
				videoKey: "v",
				kind: "batch",
				provider: "anthropic",
				model: "m",
				tokensIn: 10_000,
				tokensOut: 19_100,
				costUsd: 0.0105,
				at: 2,
			},
		]);
		expect(costLine(total)).toBe(
			`2 запроса: вход ${(17_200).toLocaleString("ru-RU")}, выход ${(20_000).toLocaleString("ru-RU")} токенов, ≈ $0,0117`,
		);
		expect(costLine(sumUsage([]))).toBe(
			"запросов к платному переводчику не было",
		);
	});
});

describe("заголовок серии", () => {
	it("Netflix: сериал · код · серия; фильм; YouTube: канал › название", () => {
		expect(
			videoTitle({
				platform: "netflix",
				videoId: "1",
				show: "Cyberpunk: Edgerunners",
				season: 1,
				episode: 8,
				title: "Stay",
				durationMs: 1,
			}),
		).toBe("Cyberpunk: Edgerunners · S01E08 · Stay");
		expect(
			videoTitle({
				platform: "netflix",
				videoId: "2",
				title: "Glass Onion",
				durationMs: 1,
			}),
		).toBe("Glass Onion");
		expect(
			videoTitle({
				platform: "youtube",
				videoId: "x",
				channel: "Vox",
				title: "Why",
				durationMs: 1,
			}),
		).toBe("Vox › Why");
	});
});

describe("watchEpisode", () => {
	it("шлёт статус при изменениях и не повторяет тот же", () => {
		const enabled = signal(true);
		const subtitles = signal<Subtitles>({ kind: "waiting" });
		const translations = signal<ReadonlyMap<string, CueTranslation>>(new Map());
		const translation = {
			status: signal<PackState>({ kind: "checking" }),
			translations,
		};
		const sent: EpisodeStatus[] = [];
		watchEpisode({ enabled, subtitles, translation }, (s) => sent.push(s));
		expect(sent).toHaveLength(1);

		subtitles.value = track;
		translation.status.value = { kind: "ready" };
		translations.value = new Map([
			["0", { ru: "да", idioms: [] }],
			["1", { ru: "нет", idioms: [], fallback: "network" }],
		]);
		expect(sent.at(-1)).toMatchObject({
			subtitles: track,
			translation: { kind: "ready" },
			translated: 2,
			fallback: 1,
		});
		const count = sent.length;
		// Новый объект с тем же содержимым — не шлём.
		subtitles.value = { ...track };
		expect(sent).toHaveLength(count);
		enabled.value = false;
		expect(sent.at(-1)?.enabled).toBe(false);
	});
});

describe("missingText", () => {
	it("причина отсутствия дорожки; есть дорожка или ищем — null", () => {
		expect(missingText({ kind: "none" })).toBe("субтитров нет");
		expect(missingText({ kind: "broken" })).toBe(
			"субтитры недоступны, обновите расширение",
		);
		expect(missingText({ kind: "waiting" })).toBeNull();
		expect(missingText(track)).toBeNull();
		expect(
			translationText(status({ subtitles: { kind: "broken" } })),
		).toBeNull();
	});
});

describe("язык видео (Я2a)", () => {
	const lang = (over: Partial<EpisodeLang> = {}): EpisodeLang => ({
		videoKey: "youtube:abc",
		current: null,
		options: ["de"],
		chosen: null,
		reason: "not-mine",
		...over,
	});

	it("звучит не мой язык, а субтитры на других есть — выбрать в панели", () => {
		const text =
			"нет субтитров на ваших языках — выберите язык видео в панели Words EX";
		expect(missingText({ kind: "none" }, lang())).toBe(text);
		expect(missingText({ kind: "none" }, lang({ reason: "no-tracks" }))).toBe(
			text,
		);
		expect(
			subtitlesText(status({ subtitles: { kind: "none" }, lang: lang() })),
		).toBe(text);
	});

	it("субтитров нет вовсе — как раньше", () => {
		expect(missingText({ kind: "none" }, lang({ options: [] }))).toBe(
			"субтитров нет",
		);
		expect(missingText({ kind: "none" })).toBe("субтитров нет");
	});

	it("подсказка об оригинале — только когда он есть", () => {
		expect(originalText(lang())).toBeNull();
		expect(originalText(lang({ original: "de" }))).toBe(
			"Есть оригинальная озвучка (Немецкий) — переключите её в настройках плеера",
		);
	});

	it("перевод с немецкого — позже", () => {
		expect(
			translationText(
				status({
					subtitles: { ...track, trackKey: "youtube:abc:de.human" },
					translation: { kind: "later", lang: "de" },
				}),
			),
		).toBe("Немецкий: перевод появится в следующих версиях");
	});

	it("статус несёт язык видео", () => {
		const sent: EpisodeStatus[] = [];
		const l = signal<EpisodeLang | null>(
			lang({ current: "de", reason: "speech" }),
		);
		watchEpisode(
			{
				enabled: signal(true),
				subtitles: signal<Subtitles>(track),
				translation: {
					status: signal<PackState>({ kind: "ready" }),
					translations: signal(new Map<string, CueTranslation>()),
				},
				lang: l,
			},
			(s) => sent.push(s),
		);
		expect(sent.at(-1)?.lang).toMatchObject({
			current: "de",
			reason: "speech",
		});
		l.value = lang({ current: "en", chosen: "en", reason: "chosen" });
		expect(sent.at(-1)?.lang).toMatchObject({ chosen: "en" });
	});
});
