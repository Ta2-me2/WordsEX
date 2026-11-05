// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { whenNoAd } from "../../src/adapters/platforms/youtube/ads";
import { createYoutubePlayer } from "../../src/adapters/platforms/youtube/player";

afterEach(() => vi.useRealTimers());

describe("whenNoAd", () => {
	it("рекламы нет — сразу true; отменённое ожидание — false", async () => {
		expect(
			await whenNoAd(
				() => false,
				() => true,
			),
		).toBe(true);
		expect(
			await whenNoAd(
				() => false,
				() => false,
			),
		).toBe(false);
	});

	it("ждёт конца рекламы", async () => {
		vi.useFakeTimers();
		let ad = true;
		const result = whenNoAd(
			() => ad,
			() => true,
			250,
		);
		await vi.advanceTimersByTimeAsync(600);
		ad = false;
		await vi.advanceTimersByTimeAsync(250);
		expect(await result).toBe(true);
	});

	it("alive стал false во время рекламы — false", async () => {
		vi.useFakeTimers();
		let alive = true;
		const result = whenNoAd(
			() => true,
			() => alive,
			250,
		);
		await vi.advanceTimersByTimeAsync(300);
		alive = false;
		await vi.advanceTimersByTimeAsync(250);
		expect(await result).toBe(false);
	});
});

describe("createYoutubePlayer.onAd", () => {
	it("сразу текущее, потом только смены ad-showing", async () => {
		const container = document.createElement("div");
		const video = document.createElement("video");
		container.append(video);
		const seen: boolean[] = [];
		createYoutubePlayer(video, container).onAd?.((ad) => seen.push(ad));
		expect(seen).toEqual([false]);
		container.classList.add("ad-showing");
		await vi.waitFor(() => expect(seen).toEqual([false, true]));
		container.classList.add("other");
		await new Promise((r) => setTimeout(r, 20));
		expect(seen).toEqual([false, true]);
		container.classList.remove("ad-showing");
		await vi.waitFor(() => expect(seen).toEqual([false, true, false]));
	});
});
