import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	originalAudioLang,
	playingAudioLang,
	speechLangOf,
} from "../../src/adapters/platforms/youtube/audio";
import {
	type Captions,
	captionsOf,
	type PlayerResponse,
} from "../../src/adapters/platforms/youtube/captions";
import type { LangCode } from "../../src/core/languages";

// Ответы плеера роликов спайка Я0a, сокращённые: дорожки субтитров (язык и вид), озвучки и
// `getAudioTrack()` до запуска (`audioTrack`). Текста субтитров в них нет.
const fixture = (id: string) =>
	JSON.parse(
		readFileSync(
			join(__dirname, "../fixtures/youtube-lang", `${id}.json`),
			"utf8",
		),
	) as PlayerResponse & { audioTrack: unknown };

const caps = (
	id: string,
	learning: LangCode[],
	playing: LangCode | null = null,
	chosen: LangCode | null = null,
) => {
	const r = fixture(id);
	return captionsOf(r, id, playing, { learning, chosen });
};

describe("язык звука YouTube (Я2a, п. 263, 264)", () => {
	it("одна озвучка — язык единственной ASR", () => {
		expect(speechLangOf(fixture("lrrBNFqG1oI"), null)).toBe("de");
		expect(speechLangOf(fixture("KdOY_aGZ1b8"), null)).toBe("fr");
		// Медленный немецкий с ASR `en` — берём как есть: язык меняют в панели.
		expect(speechLangOf(fixture("r94aqLUO0wo"), null)).toBe("en");
	});

	it("нет ASR и одна озвучка — не знаем", () => {
		expect(speechLangOf(fixture("7agOsCw71b4"), null)).toBeNull();
		expect(speechLangOf(fixture("kJQP7kiw5Fk"), null)).toBeNull();
	});

	it("автодубляж: до запуска — озвучка по умолчанию, потом — та, что играет", () => {
		const r = fixture("0kAYCBSfqAA");
		expect(speechLangOf(r, null)).toBe("en");
		expect(speechLangOf(r, "de")).toBe("de");
		expect(originalAudioLang(r)).toBe("de");
	});

	it("дубляж студии (MrBeast, 22 озвучки): по умолчанию — оригинал en.4", () => {
		const r = fixture("6C-xmYnZ_Rc");
		expect(speechLangOf(r, null)).toBe("en");
		expect(speechLangOf(r, "es")).toBe("es");
		expect(originalAudioLang(r)).toBe("en");
	});

	it("ошибка автора (немецкая речь, оригиналом помечен en-US) — не лечим", () => {
		expect(speechLangOf(fixture("AqKoKnW6QA4"), null)).toBe("en");
	});

	it("одна озвучка — оригинала нет", () => {
		expect(originalAudioLang(fixture("lrrBNFqG1oI"))).toBeNull();
	});
});

describe("playingAudioLang: внутренний объект getAudioTrack()", () => {
	it("настоящий объект автодубляжа — язык из вложенного id", () => {
		expect(playingAudioLang(fixture("0kAYCBSfqAA").audioTrack)).toBe("en");
	});

	it("до запуска (`und`) — null", () => {
		expect(playingAudioLang(fixture("lrrBNFqG1oI").audioTrack)).toBeNull();
		expect(playingAudioLang(fixture("6C-xmYnZ_Rc").audioTrack)).toBeNull();
	});

	it("вложенное поле переименовали — язык из base64 верхнего id", () => {
		expect(
			playingAudioLang({
				id: "251;ChQKBWFjb250EgtkdWJiZWQtYXV0bwoNCgRsYW5nEgVlbi1VUw",
			}),
		).toBe("en");
		expect(
			playingAudioLang({
				id: "251;ChEKBWFjb250EghvcmlnaW5hbAoNCgRsYW5nEgVkZS1ERQoHCgJ2YhIBMQ",
			}),
		).toBe("de");
	});

	it("мусор — null", () => {
		for (const v of [undefined, null, "en", 5, {}, { id: "251;!!!" }])
			expect(playingAudioLang(v)).toBeNull();
	});
});

describe("дорожка роликов спайка (готово, когда: немецкий ролик — немецкие субтитры)", () => {
	it("немецкий ролик у изучающего немецкий — немецкие от людей", () => {
		expect(caps("lrrBNFqG1oI", ["en", "de"])).toMatchObject({
			kind: "human",
			lang: "de",
			speechLang: "de",
			reason: "speech",
			options: ["de"],
		});
	});

	it("тот же ролик у изучающего только английский — нет субтитров на ваших языках", () => {
		expect(caps("lrrBNFqG1oI", ["en"])).toMatchObject({
			kind: null,
			reason: "not-mine",
			options: ["de"],
		});
	});

	it("выбор в панели открывает немецкий и изучающему английский", () => {
		expect(caps("lrrBNFqG1oI", ["en"], null, "de")).toMatchObject({
			kind: "human",
			lang: "de",
			reason: "chosen",
		});
	});

	it("автодубляж на английский, ASR только немецкая — дорожки нет, оригинал немецкий", () => {
		expect(caps("0kAYCBSfqAA", ["en", "de"])).toMatchObject({
			kind: null,
			reason: "no-tracks",
			original: "de",
		});
		// Переключили озвучку на оригинал.
		expect(caps("0kAYCBSfqAA", ["en", "de"], "de")).toMatchObject({
			kind: "asr",
			lang: "de",
		});
	});

	// «Despacito» (kJQP7kiw5Fk) раньше брался английским по угадыванию; с Н6 — по испанскому
	// названию, см. «Я10a: ролики живой проверки».
	it("английские ролики — как раньше", () => {
		expect(caps("6C-xmYnZ_Rc", ["en"])).toMatchObject({
			kind: "human",
			lang: "en",
			reason: "speech",
		});
	});

	it("испанский с корейскими субтитрами — испанские", () => {
		expect(caps("mECAxJYzj0Y", ["es"])).toMatchObject({
			kind: "human",
			lang: "es",
			options: ["es", "ko"],
		});
	});
});

// Живая проверка блока Я (Я10a, 13.12.2026): изучаемые en, de, es, fr, it, ja — как у пользователя.
describe("Я10a: ролики живой проверки", () => {
	const LEARNING: LangCode[] = ["en", "de", "es", "fr", "it", "ja"];

	it("выбор на роликах, где звук известен, — как в Dia", () => {
		// Третье — озвучка, что играла в Dia.
		const picks: [string, Partial<Captions>, LangCode?][] = [
			["lrrBNFqG1oI", { kind: "human", lang: "de", reason: "speech" }],
			["mECAxJYzj0Y", { kind: "human", lang: "es", reason: "speech" }],
			["mvnEsr64MWg", { kind: "asr", lang: "es", reason: "speech" }],
			["A3LnSY76m6E", { kind: "asr", lang: "es", reason: "speech" }, "es"],
			["e_9R40bGGtA", { kind: "human", lang: "fr", reason: "speech" }],
			["KdOY_aGZ1b8", { kind: "asr", lang: "fr", reason: "speech" }],
			["ur7munIHQUA", { kind: "asr", lang: "it", reason: "speech" }],
			// 24 дорожки от людей и одна ASR `ja`: звук японский по ASR.
			["dtAvmNUriDY", { kind: "human", lang: "ja", reason: "speech" }],
			["0kAYCBSfqAA", { kind: null, reason: "no-tracks", original: "de" }],
		];
		for (const [id, want, playing] of picks)
			expect(caps(id, LEARNING, playing), id).toMatchObject(want);
	});

	it("Н6: звук неизвестен, дорожек от людей несколько — язык названия и описания", () => {
		// Итальянский влог с дорожками en fr de it pt es: раньше брался de, первый по каталогу.
		expect(caps("7agOsCw71b4", LEARNING)).toMatchObject({
			kind: "human",
			lang: "it",
			speechLang: "it",
			reason: "speech",
		});
	});

	it("Н6: язык названия не среди изучаемых — нет субтитров на ваших языках", () => {
		expect(caps("7agOsCw71b4", ["en", "de"])).toMatchObject({
			kind: null,
			reason: "not-mine",
		});
		// «Despacito»: испанское название и описание, английские дорожки — перевод песни.
		expect(caps("kJQP7kiw5Fk", ["en"])).toMatchObject({
			kind: null,
			reason: "not-mine",
		});
		expect(caps("kJQP7kiw5Fk", ["en", "es"])).toMatchObject({
			kind: "human",
			lang: "es",
			reason: "speech",
		});
	});

	it("Н6: у языка названия нет дорожки — прежнее правило, первый изучаемый по каталогу", () => {
		// Китайский влог для изучающих китайский: название и описание английские, дорожки en нет.
		expect(caps("oLHfnK9IVZs", LEARNING)).toMatchObject({
			kind: "human",
			lang: "de",
			reason: "guess",
		});
	});

	it("Н6: выбор в панели сильнее языка названия", () => {
		expect(caps("7agOsCw71b4", LEARNING, null, "de")).toMatchObject({
			lang: "de",
			reason: "chosen",
		});
	});
});
