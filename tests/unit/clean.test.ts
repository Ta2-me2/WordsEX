// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseJson3 } from "../../src/adapters/platforms/youtube/json3";
import { cleanCue, cleanCues, isSpeakerTag } from "../../src/core/clean";
import type { Cue } from "../../src/core/cues";
import { parseTtml } from "../../src/core/formats/ttml";
import sdh from "../fixtures/json3-sdh.json";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");
const cue = (text: string): Cue => ({ id: "7", startMs: 0, endMs: 1000, text });

describe("cleanCues на серии Netflix (English CC)", () => {
	const raw = parseTtml(fixture("netflix-cc.ttml")).cues;
	const cues = cleanCues(raw);
	const byId = (id: string) => cues.find((c) => c.id === id);

	it("реплики из одних звуков и песня-пометка выпадают", () => {
		expect(raw).toHaveLength(34);
		expect(cues).toHaveLength(24);
		const dropped = raw
			.filter((r) => !cues.some((c) => c.id === r.id))
			.map((r) => r.text);
		expect(dropped).toEqual([
			"-[running footsteps]\n-[panting]",
			"[gasps]",
			"[dynamic rock music playing]",
			"[power crackles]",
			'["10:15 Saturday Night"\nby The Cure playing]',
			"[music fades]",
			"[man 1 breathing shakily]",
			"-[click, energy crackling]\n-[man 2 yelps and gurgles]",
			"-[energy crackling]\n-[man 2 groans]",
			"[spluttering]",
		]);
	});

	it("ни скобок, ни тире в начале строк", () => {
		for (const c of cues) {
			expect(c.text).not.toMatch(/[[\]()]/);
			expect(c.text).not.toMatch(/^[-–—]/m);
		}
	});

	it("id выживших — те же, что до очистки, время не меняется", () => {
		for (const c of cues) {
			const before = raw.find((r) => r.id === c.id);
			expect(before).toMatchObject({ startMs: c.startMs, endMs: c.endMs });
		}
	});

	it("говорящий в скобках уходит в speakers", () => {
		expect(byId("1")).toEqual({
			id: "1",
			startMs: 13222,
			endMs: 15432,
			text: "Hey, Roman! Roman!",
			speakers: ["boy 1"],
		});
		expect(byId("2")).not.toHaveProperty("speakers");
	});

	it("диалог — по строке на говорящего, перенос внутри реплики — пробел", () => {
		expect(byId("4")).toMatchObject({
			text: "He's got his camera.\nSo?",
			speakers: [null, "boy 1"],
		});
		expect(byId("12")).toMatchObject({
			text: "Film? What's a \"film\"?\nYou're such a gonkbrain.",
			speakers: ["boy 3", "boy 2"],
		});
		expect(byId("5")).toMatchObject({
			text: "Goes all zombie when he's got that out.",
			speakers: ["boy 2"],
		});
	});

	it("строка-звук в диалоге выпадает вместе со своим тире", () => {
		expect(byId("14")).toMatchObject({
			text: "Yeah, duh!",
			speakers: ["boy 1"],
		});
		expect(byId("30")).toMatchObject({
			text: "Lemme see some ID.",
			speakers: ["man 2"],
		});
	});

	it("речь рядом с пометкой и строки песни остаются", () => {
		expect(byId("18")?.text).toBe("Oh…");
		expect(byId("20")?.text).toBe("Mmph…");
		expect(byId("23")?.text).toBe("♪ 10:15 on a Saturday night ♪");
		expect(byId("26")?.text).toBe(
			"♪ And the tap drips Drip, drip, drip, drip ♪",
		);
	});
});

describe("cleanCues на json3 YouTube с SDH", () => {
	const cues = cleanCues(parseJson3(sdh));

	it("пометки, ♪ и пустые реплики выпадают, говорящие — по строкам", () => {
		expect(cues.map((c) => [c.id, c.text, c.speakers ?? null])).toEqual([
			["0", "Hi.", ["JOEY"]],
			["1", "Hi.\nHey!", null],
			["4", "♪ la la ♪", null],
			["5", "Who's there?", null],
			["6", "Okay.", null],
			["7", "I don't know, Ross.", ["RACHEL"]],
			["8", "Gonna be fine.", null],
		]);
	});
});

describe("cleanCue: крайние случаи", () => {
	it.each([
		["(laughs)", null],
		["♪ ♪", null],
		["-", null],
		["[sighs] Okay.", "Okay."],
		["Listen: you have to go.", "Listen: you have to go."],
		["It's 10:15.", "It's 10:15."],
		["Hey (quietly) there", "Hey there"],
		["- Yes.\n- [man] No.", "Yes.\nNo."],
	])("%j → %j", (text, expected) => {
		expect(cleanCue(cue(text))?.text ?? null).toBe(expected);
	});

	it("говорящий капсом, в том числе из нескольких слов", () => {
		expect(cleanCue(cue("DR. SMITH: Sit down."))).toMatchObject({
			text: "Sit down.",
			speakers: ["DR. SMITH"],
		});
		expect(cleanCue(cue("MAN 1: Go!"))?.speakers).toEqual(["MAN 1"]);
	});

	it("скобка без речи после неё — звук, а не говорящий", () => {
		expect(cleanCue(cue("[boy 1]"))).toBeNull();
	});
});

describe("cleanCue: говорящие от парсера (VTT, ASS)", () => {
	it("speakers из парсера переживают очистку, тире убирается", () => {
		const out = cleanCue({
			...cue("- Open the door.\n- Coming!"),
			speakers: ["Deb", "Dexter"],
		});
		expect(out?.text).toBe("Open the door.\nComing!");
		expect(out?.speakers).toEqual(["Deb", "Dexter"]);
	});

	it("говорящий из текста главнее говорящего парсера", () => {
		const out = cleanCue({ ...cue("JOEY: Hi"), speakers: ["Deb"] });
		expect(out?.speakers).toEqual(["JOEY"]);
	});

	it("без говорящих поле не появляется", () => {
		expect(cleanCue(cue("Hi"))).not.toHaveProperty("speakers");
	});
});

describe("isSpeakerTag", () => {
	it.each([
		["boy 1", true],
		["Roman", true],
		["James", true],
		["man", true],
		["sighs", false],
		["LAUGHS", false],
		["panting", false],
		["gasped", false],
		["man 2 groans", false],
		["click, energy crackling", false],
		["in Spanish", false],
		["music", false],
		["dynamic rock music playing", false],
	])("[%s] → %s", (tag, expected) => {
		expect(isSpeakerTag(tag)).toBe(expected);
	});
});
