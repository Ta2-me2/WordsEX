import { describe, expect, it } from "vitest";
import {
	EXCLUDED_DEFAULT,
	excludedInput,
	hostList,
} from "../../src/adapters/platforms/web/sites";

describe("excludedInput (Л8)", () => {
	it.each([
		["zoom.us", "zoom.us"],
		["  Zoom.US. ", "zoom.us"],
		["https://meet.google.com/abc-defg?x=1", "meet.google.com"],
		["cnn.com/live", "cnn.com"],
		["localhost:3000", "localhost"],
		["192.168.1.10:8080", "192.168.1.10"],
		["кино.рф", "xn--h1adke.xn--p1ai"],
	])("%s → %s", (input, host) => {
		expect(excludedInput(input)).toBe(host);
	});

	it.each([
		"",
		"   ",
		"youtube.com",
		"https://www.youtube.com/watch?v=1",
		"youtube.com.",
		"m.netflix.com",
		"два слова",
		"*.zoom.us",
		"chrome://extensions",
		"file:///tmp/a.html",
		"https://",
		"[::1]",
	])("«%s» отклоняется", (input) => {
		expect(excludedInput(input)).toBeNull();
	});
});

describe("hostList (Л8)", () => {
	it("нет значения — копия запасного списка, пустой список остаётся пустым", () => {
		const list = hostList(undefined, EXCLUDED_DEFAULT);
		expect(list).toEqual(EXCLUDED_DEFAULT);
		list.push("x.test");
		expect(EXCLUDED_DEFAULT).not.toContain("x.test");
		expect(hostList([], EXCLUDED_DEFAULT)).toEqual([]);
	});
});
