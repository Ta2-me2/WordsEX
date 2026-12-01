import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import { lineTranslation, lineView } from "../../src/core/practice/line";
import type { PackState } from "../../src/core/translate-runner";
import type { CueTranslation } from "../../src/core/translation";

const line = (
	ru: string,
	extra: Partial<CueTranslation> = {},
): CueTranslation => ({ ru, idioms: [], ...extra });
const map = (byCue: Record<string, CueTranslation>) =>
	new Map(Object.entries(byCue));
const ru = (id: string, byCue: Record<string, CueTranslation>) =>
	lineTranslation(id, map(byCue))?.ru ?? null;

describe("lineTranslation", () => {
	it("свой перевод — вместе с идиомами", () => {
		const own = line("раз", {
			idioms: [{ tokens: [0], expr: "one", meaning: "один" }],
		});
		expect(lineTranslation("3", map({ "3": own }))).toBe(own);
		expect(ru("0-4", { "0-4": line("раз"), "0-9": line("оба") })).toBe("раз");
	});

	it("от людей: нет своего — нет никакого", () => {
		expect(ru("3", { "2": line("два"), "4": line("четыре") })).toBeNull();
	});

	it("одна фраза LLM на две реплики", () => {
		const llm = { "0-9": line("оба", { en: "Both." }) };
		expect(ru("0-4", llm)).toBe("оба");
		expect(ru("5-9", llm)).toBe("оба");
		expect(ru("10-14", llm)).toBeNull();
	});

	it("две фразы LLM на одну реплику — по порядку слов", () => {
		expect(ru("2-9", { "6-11": line("второе"), "0-5": line("первое") })).toBe(
			"первое второе",
		);
	});

	it("накрыто не целиком — перевода нет", () => {
		expect(ru("0-9", { "0-3": line("а"), "6-9": line("б") })).toBeNull();
		expect(ru("0-9", { "2-9": line("б") })).toBeNull();
		expect(ru("0-9", { "0-7": line("а") })).toBeNull();
		expect(ru("0-9", {})).toBeNull();
		expect(ru("0-4", { "0-4": line("  ") })).toBeNull();
	});

	it("части длинной фразы с одним переводом — один раз", () => {
		expect(
			ru("0-9", { "0-4": line("да"), "5-7": line("да"), "8-9": line("нет") }),
		).toBe("да нет");
	});

	it("запасной перевод остаётся запасным", () => {
		expect(
			lineTranslation(
				"0-9",
				map({ "0-4": line("а"), "5-9": line("б", { fallback: "limit" }) }),
			),
		).toEqual({ ru: "а б", idioms: [], fallback: "limit" });
	});
});

describe("lineView", () => {
	const view = (asked: boolean, pack: PackState, own?: CueTranslation) =>
		lineView(
			"0",
			{
				status: signal(pack),
				translations: signal(map(own ? { "0": own } : {})),
			},
			asked,
		);

	it("нет перевода: сам молчит, по просьбе — пояснение", () => {
		expect(view(false, { kind: "ready" })).toBeNull();
		expect(view(true, { kind: "ready" })).toMatchObject({
			text: "Translating…",
			look: "note",
		});
		expect(view(true, { kind: "needs-key", vendor: "Gemini" })?.text).toContain(
			"Gemini key",
		);
	});

	it("есть перевод — открыт всегда", () => {
		for (const asked of [true, false])
			expect(view(asked, { kind: "ready" }, line("да"))).toEqual({
				text: "да",
				look: "open",
			});
	});

	it("у запасного — почему не основной", () => {
		const found = line("да", { fallback: "network" });
		expect(
			view(false, { kind: "ready", name: "Claude" }, found)?.source,
		).toContain("Claude");
	});
});
