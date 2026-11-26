import { describe, expect, it } from "vitest";
import {
	chooseWebTrack,
	type LoadedTrack,
} from "../../src/adapters/platforms/web/tracks";
import type { Cue } from "../../src/core/cues";

const EN = [
	"I know we haven't made our first arrest.",
	"What are you doing here with them?",
	"It was just so hard for me to say.",
	"We have to go to the house now.",
];
const RU = [
	"Я знаю, что мы ещё никого не арестовали.",
	"Что ты здесь делаешь с ними?",
	"Мне было так трудно это сказать.",
	"Нам нужно сейчас идти домой.",
];

/** 60 реплик через 3 с, текст по кругу. */
const cues = (texts: string[], from = 1000): Cue[] =>
	Array.from({ length: 60 }, (_, i) => ({
		id: String(i),
		startMs: from + i * 3000,
		endMs: from + i * 3000 + 1500,
		text: texts[i % texts.length] ?? "",
	}));

const track = (
	id: string,
	label: string,
	texts: string[],
	over: Partial<LoadedTrack> = {},
): LoadedTrack => ({
	id,
	url: `https://p.test/${id}.vtt`,
	label,
	srclang: "",
	parsed: { format: "vtt", cues: cues(texts), lang: null, textType: null },
	seenAt: 0,
	stale: false,
	...over,
});

const DURATION_MS = 3 * 60 * 1000;

describe("chooseWebTrack", () => {
	it("английская и русская — английская, написанная людьми", () => {
		const en = track("en", "", EN);
		const ru = track("ru", "", RU);
		const got = chooseWebTrack([ru, en], DURATION_MS, false);
		expect(got?.pick.id).toBe("en");
		expect(got?.kind).toBe("human");
	});

	it("«(English) Full» раньше «(English) SDH»", () => {
		const sdh = track("sdh", "(English) SDH", EN);
		const full = track("full", "(English) Full", EN);
		expect(chooseWebTrack([sdh, full], DURATION_MS, false)?.pick.id).toBe(
			"full",
		);
	});

	it("только SDH — берём её, вид cc", () => {
		const sdh = track("sdh", "(English) SDH", EN);
		const got = chooseWebTrack([sdh], DURATION_MS, false);
		expect(got?.pick.id).toBe("sdh");
		expect(got?.kind).toBe("cc");
	});

	it("дорожка прежнего видео без includeStale не берётся, с ним — берётся", () => {
		const old = track("en", "", EN, { stale: true });
		expect(chooseWebTrack([old], DURATION_MS, false)).toBeNull();
		expect(chooseWebTrack([old], DURATION_MS, true)?.pick.id).toBe("en");
	});

	it("только русская — нет", () => {
		expect(
			chooseWebTrack([track("ru", "", RU)], DURATION_MS, false),
		).toBeNull();
	});

	it("пустой список — нет", () => {
		expect(chooseWebTrack([], DURATION_MS, false)).toBeNull();
	});

	it("язык по подписи, когда srclang пуст (embf: «Eng. full - 1», «Рус. полные - 3»)", () => {
		const en = track("en", "Eng. full - 1", EN);
		const ru = track("ru", "Рус. полные - 3", RU);
		expect(chooseWebTrack([ru, en], DURATION_MS, false)?.pick.id).toBe("en");
	});
});
