import { describe, expect, it } from "vitest";
import { CLAUDE_INFO } from "../../src/adapters/translators/anthropic";
import { chooseTranslator } from "../../src/adapters/translators/choice";
import type { Translator } from "../../src/core/ports";

const claude: Translator = {
	info: CLAUDE_INFO,
	translateBatch: async () => ({ items: [] }),
};
const cloud = () => claude;

describe("chooseTranslator", () => {
	it("по умолчанию и с мусором в настройке — Chrome", () => {
		expect(chooseTranslator(undefined, "sk-ant-x", cloud)).toEqual({
			kind: "pack",
		});
		expect(chooseTranslator("gemini", "sk-ant-x", cloud)).toEqual({
			kind: "pack",
		});
		expect(chooseTranslator("chrome", "sk-ant-x", cloud)).toEqual({
			kind: "pack",
		});
	});

	it("Claude без ключа или с пустым — «нужен ключ»", () => {
		expect(chooseTranslator("anthropic", undefined, cloud)).toEqual({
			kind: "needs-key",
		});
		expect(chooseTranslator("anthropic", "  ", cloud)).toEqual({
			kind: "needs-key",
		});
	});

	it("Claude с ключом — облачный переводчик, по умолчанию спрашиваем о цене", () => {
		expect(chooseTranslator("anthropic", "sk-ant-x", cloud)).toEqual({
			kind: "cloud",
			translator: claude,
			confirm: true,
		});
		expect(chooseTranslator("anthropic", "sk-ant-x", cloud, "мусор")).toEqual({
			kind: "cloud",
			translator: claude,
			confirm: true,
		});
	});

	it("«сразу» — только явное false", () => {
		expect(chooseTranslator("anthropic", "sk-ant-x", cloud, false)).toEqual({
			kind: "cloud",
			translator: claude,
			confirm: false,
		});
	});
});
