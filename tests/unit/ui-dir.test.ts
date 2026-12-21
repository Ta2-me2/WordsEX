import { afterEach, describe, expect, it } from "vitest";
import { followUiLang, uiDir, uiLang } from "../../src/core/i18n";
import { arrowOf, isRtlUi, pairName, textDir } from "../../src/core/languages";
import { PSEUDO, PSEUDO_RTL } from "../../src/core/pseudo";

// Справа налево (этап 30b): интерфейс — по языку интерфейса, строки клипа — по своему языку.

afterEach(() => {
	uiLang.value = "en";
});

describe("направление письма", () => {
	it("интерфейс справа налево — ar, he и псевдоязык RTL", () => {
		expect(isRtlUi("ar")).toBe(true);
		expect(isRtlUi("he")).toBe(true);
		expect(isRtlUi(PSEUDO_RTL)).toBe(true);
		expect(isRtlUi(PSEUDO)).toBe(false);
		expect(isRtlUi("ru")).toBe(false);
		expect(uiDir("he")).toBe("rtl");
		expect(uiDir("de")).toBe("ltr");
	});

	it("строка клипа — по своему языку: английская реплика при арабском интерфейсе — ltr", () => {
		expect(textDir("en")).toBe("ltr");
		expect(textDir("ar")).toBe("rtl");
		expect(textDir()).toBe("ltr");
	});

	it("стрелка пары смотрит по направлению письма", () => {
		expect(arrowOf("en")).toBe("→");
		expect(arrowOf("ar")).toBe("←");
		expect(pairName({ from: "de", to: "ru" }, "en")).toBe("German → Russian");
		expect(pairName({ from: "de", to: "ru" }, PSEUDO_RTL)).toMatch(/⟧ ← ⟦/);
	});

	it("корень интерфейса следует за языком: dir и lang", () => {
		const el = { dir: "", lang: "" } as HTMLElement;
		const stop = followUiLang(el);
		expect([el.dir, el.lang]).toEqual(["ltr", "en"]);
		uiLang.value = PSEUDO_RTL;
		expect([el.dir, el.lang]).toEqual(["rtl", "en"]);
		uiLang.value = "ru";
		expect([el.dir, el.lang]).toEqual(["ltr", "ru"]);
		stop();
		uiLang.value = PSEUDO_RTL;
		expect(el.dir).toBe("ltr");
	});
});
