// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { browser } from "#imports";
import { startScout } from "../../src/adapters/platforms/web/scout";

/** Видео с размером и длиной: happy-dom ничего не раскладывает и не проигрывает. */
function addVideo(duration: number, width = 960, height = 540) {
	const video = document.createElement("video");
	const state = { duration, src: "blob:a" };
	Object.defineProperty(video, "duration", { get: () => state.duration });
	Object.defineProperty(video, "currentSrc", { get: () => state.src });
	Object.defineProperty(video, "textTracks", { value: [] });
	video.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
	document.body.append(video);
	return { video, state };
}

const fire = (video: HTMLVideoElement, type = "loadedmetadata") =>
	video.dispatchEvent(new Event(type));

describe("разведчик (Л8)", () => {
	const send = vi.fn(async (_msg: unknown) => undefined);
	const added: (() => void)[] = [];

	beforeEach(() => {
		for (const remove of added.splice(0)) remove();
		document.body.innerHTML = "";
		delete window.__wordsExScout;
		send.mockClear();
		vi.restoreAllMocks();
		vi.spyOn(browser.runtime, "sendMessage").mockImplementation(send as never);
		for (const target of [document, window]) {
			const add = target.addEventListener.bind(target);
			vi.spyOn(target, "addEventListener").mockImplementation(((
				type: string,
				cb: EventListenerOrEventListenerObject,
				options?: boolean,
			) => {
				added.push(() => target.removeEventListener(type, cb, options));
				add(type, cb, options);
			}) as never);
		}
	});

	it("нет видео — 0 сообщений", () => {
		startScout();
		expect(send).not.toHaveBeenCalled();
	});

	it("видео не подходит — 0 сообщений", () => {
		const { video } = addVideo(30);
		startScout();
		fire(video);
		expect(send).not.toHaveBeenCalled();
	});

	it("loadedmetadata подходящего — одно, повтор того же — всё ещё одно", () => {
		startScout();
		const { video } = addVideo(3000);
		fire(video);
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith({ channel: "words-ex:web", op: "found" });
		for (const type of [
			"loadedmetadata",
			"durationchange",
			"playing",
			"resize",
		])
			fire(video, type);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("видео уже готово к запуску — одно", () => {
		addVideo(3000);
		startScout();
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("длина появилась после ▶ — тогда и сообщение", () => {
		const { video, state } = addVideo(Number.NaN);
		startScout();
		expect(send).not.toHaveBeenCalled();
		state.duration = 3000;
		fire(video, "durationchange");
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("сменилось видео — ещё одно", () => {
		const { video, state } = addVideo(3000);
		startScout();
		state.duration = 2400;
		state.src = "blob:b";
		fire(video);
		expect(send).toHaveBeenCalledTimes(2);
	});

	it("iframe был 0×0 и получил размер — сообщение по resize окна", () => {
		const { video } = addVideo(3000, 0, 0);
		startScout();
		expect(send).not.toHaveBeenCalled();
		video.getBoundingClientRect = () => new DOMRect(0, 0, 960, 540);
		window.dispatchEvent(new Event("resize"));
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("двойной запуск — одно", () => {
		const { video } = addVideo(3000);
		startScout();
		startScout();
		fire(video);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("короткое видео: субтитры в списке загрузок кадра решают", () => {
		vi.spyOn(performance, "getEntriesByType").mockReturnValue([
			{ name: "https://player.test/subtitles/en.vtt" } as PerformanceEntry,
		]);
		addVideo(90);
		startScout();
		expect(send).toHaveBeenCalledTimes(1);
	});
});
