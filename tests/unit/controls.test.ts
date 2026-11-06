// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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

	it("встаёт крайней справа, после полноэкранного режима, с классом ytp-button", () => {
		const b = button();
		createYoutubeChrome(page()).placeButton(b);
		expect(b.previousElementSibling?.className).toBe("ytp-fullscreen-button");
		expect(b.nextElementSibling).toBeNull();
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
			'<button class="ytp-subtitles-button"></button><button class="ytp-fullscreen-button"></button>',
		);
		await tick();
		expect(b.isConnected).toBe(true);
		expect(b.previousElementSibling?.className).toBe("ytp-fullscreen-button");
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

	it("подсказка в стиле YouTube: своя `.ytp-tooltip`, текст и клавиша из aria, без анимации", () => {
		const player = page();
		const b = button();
		b.setAttribute("aria-label", "Words EX: на слух");
		b.setAttribute("aria-keyshortcuts", "e");
		createYoutubeChrome(player).placeButton(b);
		b.dispatchEvent(new MouseEvent("mouseenter"));
		const tip = player.querySelector<HTMLElement>("#words-ex-tooltip");
		expect(tip?.classList.contains("ytp-tooltip")).toBe(true);
		expect(tip?.style.display).toBe("");
		expect(tip?.style.transition).toBe("none");
		// CSS YouTube прячет `.ytp-tooltip[aria-hidden="true"]` прозрачностью.
		expect(tip?.hasAttribute("aria-hidden")).toBe(false);
		expect(tip?.querySelector(".ytp-tooltip-text")?.textContent).toBe(
			"Words EX: на слух",
		);
		expect(
			tip?.querySelector(".ytp-tooltip-keyboard-shortcut")?.textContent,
		).toBe("E");
		// Нажатие сменило состояние — подсказка тоже.
		b.setAttribute("aria-label", "Words EX выключен");
		b.dispatchEvent(new MouseEvent("click"));
		expect(tip?.querySelector(".ytp-tooltip-text")?.textContent).toBe(
			"Words EX выключен",
		);
		// На соседнюю кнопку плеера — сразу, без затухания.
		player.querySelector(".ytp-subtitles-button")?.classList.add("ytp-button");
		b.dispatchEvent(
			new MouseEvent("mouseleave", {
				relatedTarget: player.querySelector(".ytp-subtitles-button"),
			}),
		);
		expect(tip?.style.display).toBe("none");
		expect(tip?.getAttribute("aria-hidden")).toBe("true");
	});

	it("уход мыши не на кнопку — затухание, как у YouTube, потом скрыта; новое наведение — сразу", () => {
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const player = page();
		player.querySelector(".ytp-subtitles-button")?.classList.add("ytp-button");
		const b = button();
		createYoutubeChrome(player).placeButton(b);
		b.dispatchEvent(new MouseEvent("mouseenter"));
		const tip = player.querySelector<HTMLElement>("#words-ex-tooltip");
		b.dispatchEvent(new MouseEvent("mouseleave", { relatedTarget: player }));
		expect(tip?.style.opacity).toBe("0");
		expect(tip?.style.transition).toContain("opacity 0.2s");
		expect(tip?.style.display).toBe("");
		// Вернулись раньше, чем погасла, — снова видна, без анимации.
		b.dispatchEvent(new MouseEvent("mouseenter"));
		expect(tip?.style.opacity).toBe("");
		expect(tip?.style.transition).toBe("none");
		vi.advanceTimersByTime(500);
		expect(tip?.style.display).toBe("");
		b.dispatchEvent(new MouseEvent("mouseleave", { relatedTarget: player }));
		vi.advanceTimersByTime(140);
		expect(tip?.style.display).toBe("none");
		expect(tip?.style.opacity).toBe("");
	});

	it("подсказку YouTube не трогает: её прячут свои таймеры, а наша — отдельный элемент", () => {
		const player = page();
		player.insertAdjacentHTML(
			"beforeend",
			'<div class="ytp-tooltip ytp-bottom" style="display: none;"></div>',
		);
		const b = button();
		createYoutubeChrome(player).placeButton(b);
		b.dispatchEvent(new MouseEvent("mouseenter"));
		const own = player.querySelector<HTMLElement>(
			".ytp-tooltip:not(#words-ex-tooltip)",
		);
		expect(own?.style.display).toBe("none");
		expect(player.querySelectorAll(".ytp-tooltip")).toHaveLength(2);
	});
});

describe("YouTube: значок по соседям, логотип чуть крупнее", () => {
	it.each([
		[
			"новый интерфейс (24×24)",
			'viewBox="0 0 24 24" width="24" height="24"',
			["2.5 2.5 19 19", "24", "24"],
		],
		[
			"старый интерфейс (36×36 на 100%)",
			'viewBox="0 0 36 36" width="100%" height="100%"',
			["-2.2 -2.2 28.4 28.4", "100%", "100%"],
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
	const fullscreen = '[data-uia="control-fullscreen-enter"]';

	it("встаёт после полноэкранного режима в такой же обёртке, через распорку", () => {
		const { root, show } = page();
		show();
		const b = button();
		createNetflixChrome(root).placeButton(b);
		const anchor = root.querySelector(fullscreen) as HTMLElement;
		const slot = b.parentElement as HTMLElement;
		const anchorSlot = anchor.parentElement as HTMLElement;
		expect(slot.className).toBe(anchorSlot.className);
		expect(b.className).toBe(anchor.className);
		expect(b.firstElementChild?.className).toBe(
			anchor.firstElementChild?.className,
		);
		expect(b.querySelector("svg")).not.toBeNull();
		const gap = slot.previousElementSibling as HTMLElement;
		expect(gap.previousElementSibling).toBe(anchorSlot);
		expect(slot.nextElementSibling).toBeNull();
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
		expect(
			b.parentElement?.previousElementSibling?.previousElementSibling,
		).toBe(root.querySelector(fullscreen)?.parentElement);
	});
});
