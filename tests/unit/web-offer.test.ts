// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { offPower } from "../../src/adapters/platforms/web/offer";

describe("offPower (Л8)", () => {
	it("cycle зовёт onAccept, состояние остаётся выключенным", () => {
		const accept = vi.fn();
		const power = offPower(accept);
		power.cycle();
		expect(accept).toHaveBeenCalledTimes(1);
		expect(power.enabled.value).toBe(false);
		expect(power.temporary.value).toBe(false);
		power.cycleVideo();
		power.offForVideo();
		expect(accept).toHaveBeenCalledTimes(1);
		expect(power.enabled.value).toBe(false);
	});
});
