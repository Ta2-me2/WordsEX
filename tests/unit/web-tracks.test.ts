import { describe, expect, it } from "vitest";
import {
	chooseWebTrack,
	type LoadedTrack,
	trackRows,
} from "../../src/adapters/platforms/web/tracks";
import type { Cue } from "../../src/core/cues";

const EN_ONLY = ["en"] as const;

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
	hash: `h-${id}`,
	seenAt: 0,
	stale: false,
	...over,
});

const DURATION_MS = 3 * 60 * 1000;

describe("chooseWebTrack", () => {
	it("английская и русская — английская, написанная людьми", () => {
		const en = track("en", "", EN);
		const ru = track("ru", "", RU);
		const got = chooseWebTrack([ru, en], DURATION_MS, false, EN_ONLY);
		expect(got?.pick.id).toBe("en");
		expect(got?.kind).toBe("human");
	});

	it("«(English) Full» раньше «(English) SDH»", () => {
		const sdh = track("sdh", "(English) SDH", EN);
		const full = track("full", "(English) Full", EN);
		expect(
			chooseWebTrack([sdh, full], DURATION_MS, false, EN_ONLY)?.pick.id,
		).toBe("full");
	});

	it("только SDH — берём её, вид cc", () => {
		const sdh = track("sdh", "(English) SDH", EN);
		const got = chooseWebTrack([sdh], DURATION_MS, false, EN_ONLY);
		expect(got?.pick.id).toBe("sdh");
		expect(got?.kind).toBe("cc");
	});

	it("дорожка прежнего видео без includeStale не берётся, с ним — берётся", () => {
		const old = track("en", "", EN, { stale: true });
		expect(chooseWebTrack([old], DURATION_MS, false, EN_ONLY)).toBeNull();
		expect(chooseWebTrack([old], DURATION_MS, true, EN_ONLY)?.pick.id).toBe(
			"en",
		);
	});

	it("только русская — нет", () => {
		expect(
			chooseWebTrack([track("ru", "", RU)], DURATION_MS, false, EN_ONLY),
		).toBeNull();
	});

	it("пустой список — нет", () => {
		expect(chooseWebTrack([], DURATION_MS, false, EN_ONLY)).toBeNull();
	});

	it("язык по подписи, когда srclang пуст (embf: «Eng. full - 1», «Рус. полные - 3»)", () => {
		const en = track("en", "Eng. full - 1", EN);
		const ru = track("ru", "Рус. полные - 3", RU);
		expect(chooseWebTrack([ru, en], DURATION_MS, false, EN_ONLY)?.pick.id).toBe(
			"en",
		);
	});
});

describe("chooseWebTrack: выбор в панели (Л5)", () => {
	it("выбранная дорожка-комментарий берётся, хоть автовыбор её отверг", () => {
		const com = track("com", "English commentary", EN);
		const en = track("en", "English", EN);
		expect(
			chooseWebTrack([com, en], DURATION_MS, false, EN_ONLY),
		).toMatchObject({
			pick: { id: "en" },
			by: "auto",
		});
		expect(
			chooseWebTrack([com, en], DURATION_MS, false, EN_ONLY, "h-com"),
		).toMatchObject({ pick: { id: "com" }, kind: "human", by: "pick" });
	});

	it("выбранная русская берётся", () => {
		const en = track("en", "", EN);
		const ru = track("ru", "", RU);
		expect(
			chooseWebTrack([en, ru], DURATION_MS, false, EN_ONLY, "h-ru"),
		).toMatchObject({
			pick: { id: "ru" },
			by: "pick",
		});
	});

	it("неизвестный хеш — автовыбор", () => {
		const en = track("en", "", EN);
		expect(
			chooseWebTrack([en], DURATION_MS, false, EN_ONLY, "h-nope"),
		).toMatchObject({
			pick: { id: "en" },
			by: "auto",
		});
	});

	it("выбранная из прежнего видео без includeStale не берётся", () => {
		const old = track("old", "", RU, { stale: true });
		const en = track("en", "", EN);
		expect(
			chooseWebTrack([old, en], DURATION_MS, false, EN_ONLY, "h-old"),
		).toMatchObject({ pick: { id: "en" }, by: "auto" });
	});
});

describe("trackRows", () => {
	const long = `${"word ".repeat(30)}end`;

	it("подпись, имя файла или «Track N»; язык и отказ — из разбора", () => {
		const rows = trackRows(
			[
				track("a", "Eng. full - 1", EN),
				track("b", "", RU, { url: "https://p.test/subs/ru%20full.vtt" }),
				track("c", "", ["Zzz… hmm, brrr!"], { url: "" }),
				track("dup", "", EN, { hash: "h-a" }),
				track("old", "", EN, { stale: true }),
			],
			DURATION_MS,
			EN_ONLY,
		);
		expect(rows.map((r) => r.label)).toEqual([
			"Eng. full - 1",
			"ru full.vtt",
			"Track 3",
		]);
		expect(rows.map((r) => r.hash)).toEqual(["h-a", "h-b", "h-c"]);
		expect(rows.map((r) => r.lang)).toEqual(["en", "ru", null]);
		expect(rows.map((r) => r.reject)).toEqual([null, "not-mine", "not-mine"]);
		expect(rows[0]?.cues).toBe(60);
		expect(rows[0]?.first).toBe(EN[0]);
	});

	it("первая реплика: пустые пропущены, переносы — пробел, до 80 символов", () => {
		const t = track("a", "", EN);
		t.parsed.cues[0] = {
			...t.parsed.cues[0],
			id: "0",
			startMs: 0,
			endMs: 1,
			text: "",
		};
		t.parsed.cues[1] = {
			id: "1",
			startMs: 2,
			endMs: 3,
			text: `First line\n${long}`,
		};
		const [row] = trackRows([t], DURATION_MS, EN_ONLY);
		expect(row?.first.startsWith("First line word")).toBe(true);
		expect(row?.first).toHaveLength(80);
		expect(row?.first.endsWith("…")).toBe(true);
	});
});
