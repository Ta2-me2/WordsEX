import { resolve } from "node:path";
import {
	type BrowserContext,
	expect,
	type Frame,
	type Page,
	test,
} from "@playwright/test";
import {
	type ProbeFrame,
	type ProbeTab,
	probeKey,
} from "../../src/adapters/platforms/web/probe";
import {
	fixture,
	readSession,
	serveVideo,
	tabIdByUrl,
	withExtension,
} from "./helpers";

// Проба любых сайтов на двойнике dexterfan (этап Л1): страница `site.test`, плеер video.js-образной
// разметки в iframe `player.test`, VTT по XHR, рекламное `<video>`, HLS-плейлист с субтитрами.
// Живые сайты (антибот) проверяет пользователь.
const BUILD_DIR = resolve(".output/chrome-mv3");

const note = (type: string, description: string) =>
	test.info().annotations.push({ type, description });

const SITE = (iframe: string) => `<!doctype html><html><head>
<meta charset="utf-8"><title>Декстер 1 сезон 1 серия смотреть онлайн</title></head>
<body style="margin:0;height:3000px">
<h1 style="height:60px">Декстер</h1>
${iframe}
<script>
window.pageKeys = 0;
document.addEventListener("keydown", () => window.pageKeys++);
window.addPlayer = () => {
	const f = document.createElement("iframe");
	f.src = "https://player.test/s/1";
	f.width = 960; f.height = 540; f.allow = "fullscreen; autoplay";
	document.body.append(f);
};
</script></body></html>`;

const FRAME = (
	track: boolean,
) => `<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0">
<div id="rootVideoEl" class="video-js" style="position:relative;width:960px;height:540px">
<video id="rootVideoEl_html5_api" class="vjs-tech" src="/video.webm" muted style="width:100%;height:100%">${
	track
		? '<track kind="subtitles" srclang="en" label="English" src="/subtitles/en_1.vtt">'
		: ""
}</video>
<video src="/ad.webm" muted style="position:absolute;right:0;top:0;width:160px;height:90px"></video>
<div class="vjs-text-track-display" style="position:absolute;left:0;right:0;bottom:40px;text-align:center"></div>
</div>
<script>
window.playerKeys = 0;
document.addEventListener("keydown", (e) => { if (e.key.startsWith("Arrow")) window.playerKeys++; });
function loadSub(p) { const x = new XMLHttpRequest(); x.open("GET", p); x.send(); }
${
	track
		? ""
		: `loadSub("/subtitles/en_1.vtt"); loadSub("/subtitles/ru_1.vtt");
fetch("/hls/master.m3u8"); fetch("/api/config?id=1");`
}
setInterval(() => {
	const d = document.querySelector(".vjs-text-track-display");
	const v = document.getElementById("rootVideoEl_html5_api");
	d.innerHTML = '<div class="vjs-text-track-cue vjs-text-track-cue-ru"><div>Реплика ' + Math.floor(v.currentTime) + "</div></div>";
}, 300);
</script></body></html>`;

const MASTER = [
	"#EXTM3U",
	'#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English Full",LANGUAGE="en",URI="subs/en.m3u8"',
	'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="aud/en.m3u8"',
	'#EXT-X-STREAM-INF:BANDWIDTH=800000,SUBTITLES="subs",AUDIO="aud"',
	"video/index.m3u8",
	"",
].join("\n");

async function routeDouble(context: BrowserContext) {
	await context.route("https://site.test/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		const iframe = (src: string) =>
			`<iframe id="player" src="${src}" width="960" height="540" allow="fullscreen; autoplay"></iframe>`;
		const body =
			path === "/episode/late"
				? SITE("")
				: path === "/episode/track"
					? SITE(iframe("https://player.test/s/track"))
					: SITE(iframe("https://player.test/s/1"));
		return route.fulfill({ contentType: "text/html", body });
	});
	await context.route("https://player.test/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		const vtt = (name: string) =>
			route.fulfill({
				contentType: "text/vtt; charset=utf-8",
				headers: { "access-control-allow-origin": "*" },
				body: fixture(name),
			});
		if (path === "/s/1" || path === "/s/track")
			return route.fulfill({
				contentType: "text/html",
				body: FRAME(path === "/s/track"),
			});
		if (path === "/video.webm" || path === "/ad.webm") return serveVideo(route);
		if (path === "/subtitles/ru_1.vtt") return vtt("web-ru.vtt");
		if (path.startsWith("/subtitles/en_")) return vtt("web-en.vtt");
		if (path === "/hls/master.m3u8")
			return route.fulfill({
				contentType: "application/vnd.apple.mpegurl",
				body: MASTER,
			});
		if (path === "/api/config")
			return route.fulfill({
				contentType: "application/json",
				body: JSON.stringify({ cc: { en: "/subtitles/en_1.vtt" } }),
			});
		return route.fulfill({ status: 404, body: "" });
	});
}

/** Страница сайта открыта, кадр плеера загружен и видео знает длину. */
async function openSite(context: BrowserContext, path: string) {
	await routeDouble(context);
	const page = await context.newPage();
	await page.goto(`https://site.test${path}`);
	// Страница без iframe: кадр плеера появится позже (`addPlayer`).
	if (path === "/episode/late")
		return { page, player: null as unknown as Frame };
	const player = await playerFrame(page);
	return { page, player };
}

async function playerFrame(page: Page): Promise<Frame> {
	let frame: Frame | null = null;
	await expect
		.poll(() => {
			frame = page.frame({ url: /player\.test/ });
			return frame !== null;
		})
		.toBe(true);
	const found = frame as unknown as Frame;
	await found.waitForFunction(
		() =>
			((document.querySelector("#rootVideoEl_html5_api") as HTMLVideoElement)
				?.readyState ?? 0) >= 1,
		undefined,
		{ timeout: 15_000 },
	);
	return found;
}

/** Панель открыта на вкладке сайта, «Probe this tab» нажата. */
async function probe(context: BrowserContext, id: string) {
	const tabId = await tabIdByUrl(context, "https://site.test/*");
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
	await panel.getByRole("tab", { name: "Settings" }).click();
	await panel.getByTestId("web-probe-run").click();
	return { panel, tabId };
}

const stateOf = (context: BrowserContext, tabId: number) =>
	readSession<ProbeTab>(context, probeKey(tabId));

const playerOf = (tab: ProbeTab | undefined): ProbeFrame | undefined =>
	Object.values(tab?.frames ?? {}).find(
		(f) => !f.top && /player\.test/.test(f.url),
	);

/** Ждём, пока состояние удовлетворит `ready`, и возвращаем его. */
async function waitState(
	context: BrowserContext,
	tabId: number,
	ready: (tab: ProbeTab) => boolean,
): Promise<ProbeTab> {
	let last: ProbeTab | undefined;
	await expect
		.poll(
			async () => {
				last = await stateOf(context, tabId);
				return last ? ready(last) : false;
			},
			{ timeout: 20_000 },
		)
		.toBe(true);
	return last as ProbeTab;
}

const lastKey = (player: Frame) =>
	player.locator("#words-ex-probe").getAttribute("data-last-key");

test("Л1 проба: файлы кадра, главное видео, плашка", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openSite(context, "/episode/1");
		const { panel, tabId } = await probe(context, id);
		const tab = await waitState(context, tabId, (t) => {
			const p = playerOf(t);
			return (
				!!p &&
				p.subtitles.length === 2 &&
				p.subtitles.every((s) => s.bg && s.frame) &&
				!!p.playlists[0]?.bg
			);
		});
		const p = playerOf(tab) as ProbeFrame;
		expect(Object.keys(tab.frames)).toHaveLength(2);
		expect(tab.mainFrameId).toBe(p.frameId);
		expect(tab.injectError).toBeUndefined();
		const top = Object.values(tab.frames).find((f) => f.top) as ProbeFrame;
		expect(top.videos).toHaveLength(0);
		// Главное — видео 960×540, а не реклама 160×90.
		expect(p.videos).toHaveLength(2);
		expect(p.videos[p.main]).toMatchObject({ width: 960, height: 540 });
		// Файлы субтитров: оба по XHR, видны в списке загрузок кадра, фон и кадр их скачали.
		const urls = p.subtitles.map((s) => s.url.split("/").pop());
		expect(urls.sort()).toEqual(["en_1.vtt", "ru_1.vtt"]);
		for (const s of p.subtitles) {
			expect(s.source).toBe("buffer");
			expect(s.initiator).toBe("xmlhttprequest");
			expect(s.bg?.ok).toBe(true);
			expect(s.frame?.ok).toBe(true);
			expect(s.bg?.format).toBe("vtt");
			expect(s.bg?.head.startsWith("WEBVTT")).toBe(true);
		}
		// HLS: дорожка субтитров и звук — в плейлисте.
		const master = p.playlists[0]?.bg?.playlist;
		expect(master?.subtitles[0]?.name).toBe("English Full");
		expect(master?.audio).toHaveLength(1);
		expect(p.others.some((o) => o.url.includes("/api/config"))).toBe(true);
		// Плашка — в кадре плеера, на верхней странице её нет.
		await expect(player.locator("#words-ex-probe")).toBeVisible();
		await expect(page.locator("#words-ex-probe")).toHaveCount(0);
		expect(p.container).toContain("rootVideoEl");
		expect(p.containerPositioned).toBe(false);
		const summary = panel.getByTestId("web-probe-summary");
		await expect(summary).toContainText("★");
		await expect(summary).toContainText("субтитры 2 (vtt");
		note("вставка", `${tab.injectedFrames} кадра за ${tab.injectMs} мс`);
		note(
			"скачивание",
			`фон ${p.subtitles[0]?.bg?.ms} мс, кадр ${p.subtitles[0]?.frame?.ms} мс`,
		);
	});
});

test("Л1 проба: новый файл после включения — через PerformanceObserver", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openSite(context, "/episode/1");
		const { tabId } = await probe(context, id);
		await waitState(context, tabId, (t) => playerOf(t)?.subtitles.length === 2);
		await player.evaluate(() =>
			(window as unknown as { loadSub(p: string): void }).loadSub(
				"/subtitles/en_2.vtt",
			),
		);
		const tab = await waitState(context, tabId, (t) =>
			(playerOf(t)?.subtitles ?? []).some(
				(s) => s.url.endsWith("en_2.vtt") && !!s.bg,
			),
		);
		const hit = playerOf(tab)?.subtitles.find((s) =>
			s.url.endsWith("en_2.vtt"),
		);
		expect(hit?.source).toBe("observer");
		expect(hit?.bg?.ok).toBe(true);
	});
});

test("Л1 проба: «скачать» у прочей загрузки", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openSite(context, "/episode/1");
		const { panel, tabId } = await probe(context, id);
		await waitState(context, tabId, (t) =>
			(playerOf(t)?.others ?? []).some((o) => o.url.includes("/api/config")),
		);
		const row = panel
			.getByTestId("web-probe-others")
			.locator("li", { hasText: "/api/config" });
		await row.getByTestId("web-probe-fetch").click();
		const tab = await waitState(
			context,
			tabId,
			(t) => Object.keys(t.extra).length === 1,
		);
		expect(Object.values(tab.extra)[0]?.format).toBe("json");
		await expect(row).toContainText('"cc"');
	});
});

test("Л1 проба: ← → в кадре гасят клавиши плеера и двигают currentTime", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openSite(context, "/episode/1");
		const { tabId } = await probe(context, id);
		await waitState(context, tabId, (t) => playerOf(t)?.plate === true);
		await player.evaluate(() => {
			const v = document.querySelector(
				"#rootVideoEl_html5_api",
			) as HTMLVideoElement;
			v.pause();
			v.currentTime = 5;
		});
		await player.locator("#rootVideoEl").click();
		await player.page().keyboard.press("ArrowRight");
		const tab = await waitState(
			context,
			tabId,
			(t) => !!playerOf(t)?.seeks.length,
		);
		const seek = playerOf(tab)?.seeks.at(-1);
		expect(seek).toMatchObject({ key: "ArrowRight", target: 7, ok: true });
		expect(Math.abs((seek?.landed ?? 0) - 7)).toBeLessThan(0.5);
		await expect.poll(() => lastKey(player as Frame)).toBe("ArrowRight:frame");
		expect(
			await player.evaluate(
				() => (window as unknown as { playerKeys: number }).playerKeys,
			),
		).toBe(0);
		note("сдвиг currentTime", `${seek?.ms} мс до seeked`);
	});
});

test("Л1 проба: клавиши из верхней страницы идут в кадр через фон", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openSite(context, "/episode/1");
		const { tabId } = await probe(context, id);
		await waitState(context, tabId, (t) => playerOf(t)?.plate === true);
		await expect(player.locator("#words-ex-probe")).toBeVisible();
		// Верхний кадр узнаёт о главном кадре сообщением фона.
		await page.waitForTimeout(500);
		await page.bringToFront();
		await page.locator("h1").click();
		await page.keyboard.press("ArrowLeft");
		await expect.poll(() => lastKey(player as Frame)).toBe("ArrowLeft:relay");
		expect(
			await page.evaluate(
				() => (window as unknown as { pageKeys: number }).pageKeys,
			),
		).toBe(0);
		expect(
			await player.evaluate(
				() => (window as unknown as { playerKeys: number }).playerKeys,
			),
		).toBe(0);
		expect(await page.evaluate(() => window.scrollY)).toBe(0);
		const tab = await waitState(context, tabId, (t) =>
			(playerOf(t)?.keys ?? []).some((k) => k.from === "relay"),
		);
		const hit = playerOf(tab)?.keys.find((k) => k.from === "relay");
		note("клавиша через фон", `${hit?.ms} мс`);
	});
});

test("Л1 проба: реплика плеера найдена", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openSite(context, "/episode/1");
		const { tabId } = await probe(context, id);
		await waitState(context, tabId, (t) => playerOf(t)?.plate === true);
		await player.evaluate(() =>
			(
				document.querySelector("#rootVideoEl_html5_api") as HTMLVideoElement
			).play(),
		);
		const tab = await waitState(context, tabId, (t) =>
			(playerOf(t)?.captions ?? []).some((c) =>
				c.items.some(
					(i) =>
						i.path.includes("vjs-text-track-cue") &&
						i.text.startsWith("Реплика"),
				),
			),
		);
		expect(playerOf(tab)?.canvasOverVideo).toBe(false);
	});
});

test("Л1 проба: iframe, появившийся позже, получает скрипт сам", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openSite(context, "/episode/late");
		const { tabId } = await probe(context, id);
		const first = await waitState(
			context,
			tabId,
			(t) => Object.keys(t.frames).length === 1,
		);
		expect(first.mainFrameId).toBeNull();
		// Второй раз «Probe this tab» не нажимаем: iframe подхватывается сам.
		await page.evaluate(() =>
			(window as unknown as { addPlayer(): void }).addPlayer(),
		);
		const tab = await waitState(
			context,
			tabId,
			(t) => playerOf(t)?.plate === true,
		);
		expect(playerOf(tab)?.via).toBe("iframe");
		const frame = page.frame({ url: /player\.test/ }) as Frame;
		await expect(frame.locator("#words-ex-probe")).toBeVisible();
	});
});

test("Л1 проба: повторный запуск не дублирует", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openSite(context, "/episode/1");
		const { panel, tabId } = await probe(context, id);
		await waitState(context, tabId, (t) => playerOf(t)?.plate === true);
		await panel.getByTestId("web-probe-run").click();
		await waitState(context, tabId, (t) => playerOf(t)?.plate === true);
		await expect(player.locator("#words-ex-probe")).toHaveCount(1);
		const before = playerOf(await stateOf(context, tabId))?.keys.length ?? 0;
		await player.locator("#rootVideoEl").click();
		await player.page().keyboard.press("ArrowRight");
		const tab = await waitState(
			context,
			tabId,
			(t) => (playerOf(t)?.keys.length ?? 0) > before,
		);
		await player.page().waitForTimeout(500);
		const after = playerOf(await stateOf(context, tabId))?.keys.length;
		expect(playerOf(tab)?.keys.length).toBe(before + 1);
		expect(after).toBe(before + 1);
	});
});

test("Л1 проба: родной <track>", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openSite(context, "/episode/track");
		const { tabId } = await probe(context, id);
		const tab = await waitState(
			context,
			tabId,
			(t) => !!playerOf(t)?.tracks.length,
		);
		const p = playerOf(tab);
		expect(p?.trackEls[0]?.srclang).toBe("en");
		expect(p?.tracks[0]?.cues ?? 0).toBeGreaterThan(0);
		expect(p?.tracks[0]?.firstCue).not.toBe("");
		// Дорожка читалась в режиме hidden и вернулась в disabled.
		expect(p?.tracks[0]?.mode).toBe("disabled");
	});
});
