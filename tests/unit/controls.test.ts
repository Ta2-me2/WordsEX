// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createNetflixChrome } from "../../src/adapters/platforms/netflix/controls";
import { createYoutubeChrome } from "../../src/adapters/platforms/youtube/controls";

const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name), "utf8");
const button = () => {
	const b = document.createElement("button");
	b.id = "words-ex-button";
	b.innerHTML = "<svg></svg>";
	return b;
};
// MutationObserver срабатывает микрозадачей.
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("YouTube: кнопка в панели", () => {
	const page = () => {
		document.body.innerHTML = `<div id="movie_player"><div class="ytp-right-controls">
			<button class="ytp-subtitles-button"></button><button class="ytp-fullscreen-button"></button>
		</div></div>`;
		return document.getElementById("movie_player") as HTMLElement;
	};

	it("встаёт перед кнопкой субтитров, с классом ytp-button", () => {
		const b = button();
		createYoutubeChrome(page()).placeButton(b);
		expect(b.nextElementSibling?.className).toBe("ytp-subtitles-button");
		expect(b.classList.contains("ytp-button")).toBe(true);
	});

	it("возвращается, когда YouTube перерисовал панель", async () => {
		const player = page();
		const b = button();
		createYoutubeChrome(player).placeButton(b);
		const right = player.querySelector(".ytp-right-controls");
		right?.replaceChildren();
		right?.insertAdjacentHTML(
			"beforeend",
			'<button class="ytp-subtitles-button"></button>',
		);
		await tick();
		expect(b.isConnected).toBe(true);
		expect(b.nextElementSibling?.className).toBe("ytp-subtitles-button");
	});

	it("панели ещё нет — встаёт, когда появится", async () => {
		document.body.innerHTML = '<div id="movie_player"></div>';
		const player = document.getElementById("movie_player") as HTMLElement;
		const b = button();
		createYoutubeChrome(player).placeButton(b);
		expect(b.isConnected).toBe(false);
		player.innerHTML = '<div class="ytp-right-controls"></div>';
		await tick();
		expect(b.parentElement?.className).toBe("ytp-right-controls");
	});
});

describe("YouTube: значок как у соседей", () => {
	it.each([
		[
			"новый интерфейс (24×24)",
			'viewBox="0 0 24 24" width="24" height="24"',
			["0 0 24 24", "24", "24"],
		],
		[
			"старый интерфейс (36×36 на 100%)",
			'viewBox="0 0 36 36" width="100%" height="100%"',
			["-6 -6 36 36", "100%", "100%"],
		],
	])("%s", (_name, attrs, [viewBox, width, height]) => {
		// Expand с полем 32×32 стоит первым — эталоном не берём.
		document.body.innerHTML = `<div id="movie_player"><div class="ytp-right-controls">
			<button class="ytp-expand-right-bottom-section-button ytp-button"><svg viewBox="0 0 32 32" width="100%" height="100%"></svg></button>
			<button class="ytp-subtitles-button ytp-button"><div><svg ${attrs}></svg></div></button>
		</div></div>`;
		const b = button();
		createYoutubeChrome(
			document.getElementById("movie_player") as HTMLElement,
		).placeButton(b);
		const svg = b.querySelector("svg");
		expect([
			svg?.getAttribute("viewBox"),
			svg?.getAttribute("width"),
			svg?.getAttribute("height"),
		]).toEqual([viewBox, width, height]);
	});
});

describe("Netflix: кнопка в панели (разметка живой серии)", () => {
	const page = () => {
		const html = fixture("netflix-page.html");
		const doc = new DOMParser().parseFromString(html, "text/html");
		const template = doc.getElementById("controls") as HTMLTemplateElement;
		document.body.innerHTML =
			'<div class="watch-video"><div class="bottom"></div></div>';
		const root = document.querySelector(".watch-video") as HTMLElement;
		const bottom = root.querySelector(".bottom") as HTMLElement;
		return {
			root,
			show: () => bottom.append(template.content.cloneNode(true)),
			hide: () => bottom.replaceChildren(),
		};
	};
	const audio = '[data-uia="control-audio-subtitle"]';

	it("встаёт перед «Аудио и субтитры» в такой же обёртке, с распоркой", () => {
		const { root, show } = page();
		show();
		const b = button();
		createNetflixChrome(root).placeButton(b);
		const anchor = root.querySelector(audio) as HTMLElement;
		const slot = b.parentElement as HTMLElement;
		const anchorSlot = anchor.parentElement as HTMLElement;
		expect(slot.className).toBe(anchorSlot.className);
		expect(b.className).toBe(anchor.className);
		expect(b.firstElementChild?.className).toBe(
			anchor.firstElementChild?.className,
		);
		expect(b.querySelector("svg")).not.toBeNull();
		const gap = slot.nextElementSibling as HTMLElement;
		expect(gap.nextElementSibling).toBe(anchorSlot);
		expect(gap.style.width).toBe("3rem");
	});

	it("панель спряталась и появилась — кнопка снова на месте", async () => {
		const { root, show, hide } = page();
		const b = button();
		createNetflixChrome(root).placeButton(b);
		show();
		await tick();
		expect(b.isConnected).toBe(true);
		hide();
		await tick();
		expect(b.isConnected).toBe(false);
		show();
		await tick();
		expect(root.querySelectorAll("#words-ex-button")).toHaveLength(1);
		expect(b.parentElement?.nextElementSibling?.nextElementSibling).toBe(
			root.querySelector(audio)?.parentElement,
		);
	});
});
