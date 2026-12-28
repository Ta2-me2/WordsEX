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
import { contentKey } from "../../src/core/content-key";
import { parseSubtitleFile } from "../../src/core/formats/parse";
import {
	AUTOPLAY,
	bridgeSnapshot,
	fixture,
	inboxFiles,
	packEntries,
	readAudio,
	readDb,
	readDownloads,
	readPeeks,
	readSession,
	serveVideo,
	spyDownloads,
	storeSettings,
	TAB_SHARE,
	tabIdByUrl,
	useTone,
	withBridge,
	withExtension,
} from "./helpers";

// Проба любых сайтов на двойнике dexterfan (этап Л1): страница `site.test`, плеер video.js-образной
// разметки в iframe `player.test`, VTT по XHR, рекламное `<video>`, HLS-плейлист с субтитрами.
// Живые сайты (антибот) проверяет пользователь.
const BUILD_DIR = resolve(".output/chrome-mv3");

const note = (type: string, description: string) =>
	test.info().annotations.push({ type, description });

const SITE = (
	iframe: string,
	title = "Декстер 1 сезон 1 серия смотреть онлайн",
) => `<!doctype html><html><head>
<meta charset="utf-8"><title>${title}</title></head>
<body style="margin:0;height:3000px">
<h1 style="height:60px">Декстер</h1>
${iframe}
<script>
window.pageKeys = 0;
document.addEventListener("keydown", () => window.pageKeys++);
window.removePlayer = () => document.getElementById("player")?.remove();
window.addPlayer = (src = "https://player.test/s/1", w = 960, h = 540) => {
	const f = document.createElement("iframe");
	f.src = src;
	f.width = w; f.height = h; f.allow = "fullscreen; autoplay";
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

// Двойник этапа Л3: файлы по XHR (`xhr`), родные `<track>` без `srclang` (`track`) или рекламное
// `<video>` поверх главного, пока тест не вызовет `endAd()` (`ad`). `none` (Л5) — субтитров нет вовсе.
const FRAME_L3 = (
	kind: "xhr" | "track" | "ad" | "none" | "de",
) => `<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0">
<div id="rootVideoEl" class="video-js" style="position:relative;width:960px;height:540px">
<video id="rootVideoEl_html5_api" class="vjs-tech" src="/video.webm" muted style="width:100%;height:100%">${
	kind === "track"
		? '<track kind="subtitles" label="Eng. full - 1" src="/subtitles/l3_en.vtt"><track kind="subtitles" label="Рус. полные - 2" src="/subtitles/l3_ru.vtt">'
		: ""
}</video>
<video src="/ad.webm" muted style="position:absolute;right:0;top:0;width:160px;height:90px"></video>
${
	kind === "ad"
		? '<video id="ad" src="/ad.webm" muted autoplay loop style="position:absolute;left:0;top:0;width:100%;height:100%"></video>'
		: ""
}
</div>
<script>
window.endAd = () => document.getElementById("ad")?.remove();
${
	kind === "track" || kind === "none"
		? ""
		: `function loadSub(p) { const x = new XMLHttpRequest(); x.open("GET", p); x.send(); }
loadSub("/subtitles/l3_en.vtt"); loadSub(${kind === "de" ? '"/subtitles/l3_de.vtt"' : '"/subtitles/l3_ru.vtt"'});`
}
</script></body></html>`;

// Двойники этапа Л4 — размеры через 100vw/100vh, iframe любого размера. `vjs` — video.js с панелью
// и кнопкой полного экрана, плеер рисует русскую реплику; `plain` — незнакомый плеер, рисует
// английскую реплику в `.subs`; `track` — родной `<track default>` (режим `showing`).
const L4_CUES = [
	[1, 3, "lt was a long day."],
	[5, 7, "What are you doing here with them?"],
	[9, 11, "I know we haven't made our first arrest."],
	[13, 15, "We have to go to the house now."],
	[16, 18, "It was just so hard for me to say."],
];

const FRAME_L4 = (
	kind: "vjs" | "plain" | "track",
	/** Л4c: у кадра нет переводчика Chrome, как в чужом iframe без `allow="translator"`. */
	noTranslator = false,
	/** Я3: ещё и немецкая дорожка. */
	german = false,
) => `<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0;overflow:hidden">
${
	kind === "vjs"
		? `<div id="rootVideoEl" class="video-js" style="position:relative;width:100vw;height:100vh">
<video id="rootVideoEl_html5_api" class="vjs-tech" src="/video.webm" muted style="width:100%;height:100%;display:block"></video>
<div class="vjs-text-track-display" style="position:absolute;left:0;right:0;bottom:40px;text-align:center;color:#fff"></div>
<div class="vjs-control-bar" style="position:absolute;left:0;right:0;bottom:0;height:30px;display:flex;justify-content:flex-end;background:rgba(0,0,0,.5)">
<button class="vjs-play-control vjs-control vjs-button">play</button>
<button class="vjs-fullscreen-control vjs-control vjs-button" onclick="document.getElementById('rootVideoEl').requestFullscreen()">full</button>
</div>
</div>`
		: `<div id="wrap" style="position:relative;width:100vw;height:100vh">
<div id="stage" style="position:relative;width:100%;height:100%">
<video src="/video.webm" muted style="width:100%;height:100%;display:block">${
				kind === "track"
					? '<track kind="subtitles" label="English" src="/subtitles/l3_en.vtt" default>'
					: ""
			}</video>
${kind === "plain" ? '<div class="subs" style="position:absolute;left:0;right:0;bottom:60px;text-align:center;color:#fff"><span class="line"></span></div>' : ""}
${
	kind === "track"
		? `<div class="bar" style="position:absolute;left:0;right:0;bottom:0;height:40px;display:flex;justify-content:flex-end;background:rgba(0,0,0,.5)">
<button class="pjs-vol" style="width:40px;height:40px"><svg width="20" height="20"></svg></button>
<button id="fs" style="width:40px;height:40px" onclick="document.getElementById('stage').requestFullscreen()"><svg class="icon-fullscreen" width="20" height="20"></svg></button>
</div>`
		: `<button id="fs" style="position:absolute;left:8px;bottom:8px" onclick="document.getElementById('stage').requestFullscreen()">full</button>`
}
</div>
</div>`
}
<script>
${
	noTranslator
		? 'localStorage.setItem("words-ex:fake-translator", "unavailable");'
		: 'localStorage.removeItem("words-ex:fake-translator");'
}
window.playerKeys = [];
document.addEventListener("keydown", (e) => window.playerKeys.push(e.code));
function loadSub(p) { const x = new XMLHttpRequest(); x.open("GET", p); x.send(); }
${
	kind === "vjs"
		? `loadSub("/subtitles/l3_en.vtt"); loadSub("/subtitles/l3_ru.vtt");${german ? ' loadSub("/subtitles/l3_de.vtt");' : ""}
setInterval(() => {
	const d = document.querySelector(".vjs-text-track-display");
	const v = document.getElementById("rootVideoEl_html5_api");
	d.innerHTML = '<div class="vjs-text-track-cue vjs-text-track-cue-ru"><div>Реплика ' + Math.floor(v.currentTime) + "</div></div>";
}, 300);`
		: kind === "plain"
			? `loadSub("/subtitles/l3_en.vtt");
const cues = ${JSON.stringify(L4_CUES)};
setInterval(() => {
	const t = document.querySelector("video").currentTime;
	const cue = cues.find(([a, b]) => a <= t && t <= b);
	document.querySelector(".line").textContent = cue ? cue[2] : "";
}, 200);`
			: ""
}
</script></body></html>`;

// Двойник «одноразовых» субтитров (живая проверка myflixerz 28.11.2026, п. 247): плеер берёт файл по
// адресу без расширения, только когда его попросят (`loadSubs()` — человек выбрал English в меню), и
// второй раз сервер его не отдаёт. `fetch` — как у fetch-плееров, `xhr` — `arraybuffer`, как hls.js.
const FRAME_ONCE = (
	kind: "fetch" | "xhr",
) => `<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0;overflow:hidden">
<div id="wrap" style="position:relative;width:100vw;height:100vh">
<video src="/video.webm" muted style="width:100%;height:100%;display:block"></video>
</div>
<script>
window.loadSubs = () => {
${
	kind === "fetch"
		? '\tfetch("/opaque/sub?id=1").then((r) => r.text());'
		: '\tconst x = new XMLHttpRequest(); x.open("GET", "/opaque/sub?id=2"); x.responseType = "arraybuffer"; x.send();'
}
};
</script></body></html>`;

const MASTER = [
	"#EXTM3U",
	'#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English Full",LANGUAGE="en",URI="subs/en.m3u8"',
	'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="aud/en.m3u8"',
	'#EXT-X-STREAM-INF:BANDWIDTH=800000,SUBTITLES="subs",AUDIO="aud"',
	"video/index.m3u8",
	"",
].join("\n");

/** Сколько раз отдан одноразовый файл субтитров (`/opaque/sub`). */
let onceServed = 0;

async function routeDouble(context: BrowserContext) {
	onceServed = 0;
	await context.route("https://site.test/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		const iframe = (src: string) =>
			`<iframe id="player" src="${src}" width="960" height="540" allow="fullscreen; autoplay"></iframe>`;
		const body =
			path === "/episode/late"
				? SITE("")
				: path === "/episode/track"
					? SITE(iframe("https://player.test/s/track"))
					: path === "/episode/l6-movie"
						? SITE(
								iframe("https://player.test/s/l3"),
								"Мачо и ботан (2012) смотреть онлайн — Kinogo",
							)
						: /^\/episode\/l[3457]/.test(path)
							? SITE(iframe(`https://player.test/s/${path.split("/").pop()}`))
							: SITE(iframe("https://player.test/s/1"));
		return route.fulfill({ contentType: "text/html", body });
	});
	// Зеркало той же серии: другой сайт и заголовок, тот же плеер и те же субтитры.
	await context.route("https://mirror.test/**", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: SITE(
				`<iframe id="player" src="https://player.test/s/l3" width="960" height="540" allow="fullscreen; autoplay"></iframe>`,
				"Dexter S01E01 - watch online | Mirror",
			),
		}),
	);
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
		if (
			path === "/s/l3" ||
			path === "/s/l3-track" ||
			path === "/s/l3-ad" ||
			path === "/s/l3-de" ||
			path === "/s/l5-none"
		)
			return route.fulfill({
				contentType: "text/html",
				body: FRAME_L3(
					path === "/s/l3-track"
						? "track"
						: path === "/s/l3-ad"
							? "ad"
							: path === "/s/l3-de"
								? "de"
								: path === "/s/l5-none"
									? "none"
									: "xhr",
				),
			});
		if (
			path === "/s/l4" ||
			path === "/s/l4-plain" ||
			path === "/s/l4-track" ||
			path === "/s/l4c" ||
			path === "/s/l4c-de"
		)
			return route.fulfill({
				contentType: "text/html",
				body: FRAME_L4(
					path === "/s/l4-plain"
						? "plain"
						: path === "/s/l4-track"
							? "track"
							: "vjs",
					path === "/s/l4c" || path === "/s/l4c-de",
					path === "/s/l4c-de",
				),
			});
		if (path === "/s/l7-fetch" || path === "/s/l7-xhr")
			return route.fulfill({
				contentType: "text/html",
				body: FRAME_ONCE(path === "/s/l7-fetch" ? "fetch" : "xhr"),
			});
		// Одноразовый адрес: второй запрос — 404, как «404 Removed» у lightspeed.st.
		if (path === "/opaque/sub") {
			onceServed++;
			return onceServed === 1
				? route.fulfill({
						contentType: "text/plain",
						headers: { "access-control-allow-origin": "*" },
						body: fixture("web-l3-en.vtt"),
					})
				: route.fulfill({ status: 404, body: "Removed" });
		}
		if (path === "/subtitles/l3_en.vtt") return vtt("web-l3-en.vtt");
		if (path === "/subtitles/l3_ru.vtt") return vtt("web-l3-ru.vtt");
		if (path === "/subtitles/l3_de.vtt") return vtt("web-l3-de.vtt");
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
async function openSite(
	context: BrowserContext,
	path: string,
	origin = "https://site.test",
) {
	await routeDouble(context);
	const page = await context.newPage();
	await page.goto(`${origin}${path}`);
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
			((
				(document.querySelector("#rootVideoEl_html5_api") ??
					document.querySelector("video")) as HTMLVideoElement | null
			)?.readyState ?? 0) >= 1,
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

// ───────────────────────── Этап Л3: источник «любой сайт» ─────────────────────────

interface TabStatus {
	enabled: boolean;
	subtitles: {
		kind: string;
		videoKey?: string;
		trackKey?: string;
		cues?: number;
	};
	translated: number;
}

// Ключ видео — по тексту английских реплик файла, до чистки OCR (DECISIONS п. 210).
const L3_KEY = `web:${contentKey(parseSubtitleFile(fixture("web-l3-en.vtt").toString())?.cues ?? [])}`;
const L3_TRACK = `${L3_KEY}:en.human`;
const L3_TRANSLATION = `${L3_TRACK}:chrome:en-ru:1`;

// Статус вкладки для панели «Серия» (`tab-status.ts`: тот модуль тянет `#imports`).
const statusKey = (tabId: number) => `words-ex:tab:${tabId}`;

const tabStatus = (context: BrowserContext, tabId: number) =>
	readSession<TabStatus>(context, statusKey(tabId));

async function waitStatus(
	context: BrowserContext,
	tabId: number,
	ready: (status: TabStatus) => boolean,
): Promise<TabStatus> {
	let last: TabStatus | undefined;
	await expect
		.poll(
			async () => {
				last = await tabStatus(context, tabId);
				return last ? ready(last) : false;
			},
			{ timeout: 30_000 },
		)
		.toBe(true);
	return last as TabStatus;
}

async function clearStatus(context: BrowserContext, tabId: number) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate(async (key) => {
		const { chrome } = globalThis as unknown as {
			chrome: { storage: { session: { remove(k: string): Promise<void> } } };
		};
		await chrome.storage.session.remove(key);
	}, statusKey(tabId));
}

/** Первое включение сайта из панели: кнопка «Words EX on this site» (право в сборке E2E выдано). */
async function enableSite(
	context: BrowserContext,
	id: string,
	pattern: string,
): Promise<number> {
	const tabId = await tabIdByUrl(context, pattern);
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
	await panel.getByTestId("web-site-enable").click();
	await expect(panel.getByTestId("web-site-on")).toBeVisible();
	await panel.close();
	return tabId;
}

const frameLines = (frame: Frame) =>
	frame.evaluate(() =>
		Number(document.documentElement.dataset.wordsExTranslated ?? 0),
	);

const playerOnPage = async (page: Page): Promise<Frame> => {
	let frame: Frame | null = null;
	await expect
		.poll(() => {
			frame = page.frame({ url: /player\.test/ });
			return frame !== null;
		})
		.toBe(true);
	return frame as unknown as Frame;
};

test("Л3: без включения сайт не трогаем", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		const { page, player } = await openSite(context, "/episode/l3");
		const tabId = await tabIdByUrl(context, "https://site.test/*");
		await page.waitForTimeout(2000);
		await expect(player.locator("#words-ex-overlay")).toHaveCount(0);
		await expect(page.locator("#words-ex-overlay")).toHaveCount(0);
		expect(await tabStatus(context, tabId)).toBeUndefined();
	});
});

test("Л3: дорожка приходит в ядро, рекламное видео не сбивает выбор", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openSite(context, "/episode/l3");
		const tabId = await enableSite(context, id, "https://site.test/*");
		const status = await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.kind === "track",
		);
		expect(status.subtitles).toEqual({
			kind: "track",
			videoKey: L3_KEY,
			trackKey: L3_TRACK,
			cues: 5,
		});
		await expect
			.poll(() => readDb(context, "videos", L3_KEY))
			.toMatchObject({
				platform: "web",
				show: "Декстер",
				season: 1,
				episode: 1,
				site: "site.test",
				pageUrl: "https://site.test/episode/l3",
			});
		// Дорожка в кэше — после чистки OCR: «lt was» стало «It was».
		await expect
			.poll(async () => {
				const track = await readDb(context, "tracks", L3_TRACK);
				return (track?.cues as { text: string }[] | undefined)?.[0]?.text;
			})
			.toBe("It was a long day.");
		// Оверлей — в кадре плеера, на верхней странице его нет.
		await expect(player.locator("#words-ex-overlay")).toHaveCount(1);
		await expect(page.locator("#words-ex-overlay")).toHaveCount(0);
	});
});

test("Л3: повторное открытие — дорожка и перевод из кэша", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openSite(context, "/episode/l3");
		const tabId = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, tabId, (s) => s.translated === 5);
		expect(await frameLines(player)).toBe(5);
		const track = await readDb(context, "tracks", L3_TRACK);
		const translation = await readDb(context, "translations", L3_TRANSLATION);
		expect(Object.keys(translation?.byCue ?? {})).toHaveLength(5);

		// Перезагрузка без панели: скрипт регистрируется для сайта и встаёт сам.
		await clearStatus(context, tabId);
		await page.reload();
		const status = await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.kind === "track" && s.translated === 5,
		);
		expect(status.subtitles.trackKey).toBe(L3_TRACK);
		expect(await frameLines(await playerOnPage(page))).toBe(0);
		const after = await readDb(context, "tracks", L3_TRACK);
		expect(after?.fetchedAt).toBe(track?.fetchedAt);
		expect(
			(await readDb(context, "translations", L3_TRANSLATION))?.byCue,
		).toEqual(translation?.byCue);
	});
});

test("Л3: та же серия на зеркале — тот же ключ, перевод из кэша", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openSite(context, "/episode/l3");
		const first = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, first, (s) => s.translated === 5);

		const { player: mirror } = await openSite(
			context,
			"/watch/1",
			"https://mirror.test",
		);
		const second = await enableSite(context, id, "https://mirror.test/*");
		const status = await waitStatus(
			context,
			second,
			(s) => s.subtitles.kind === "track" && s.translated === 5,
		);
		expect(status.subtitles.videoKey).toBe(L3_KEY);
		expect(await frameLines(mirror)).toBe(0);
		await expect
			.poll(async () => (await readDb(context, "videos", L3_KEY))?.site)
			.toBe("mirror.test");
	});
});

test("Л3: родные <track> без srclang — английская по подписи", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openSite(context, "/episode/l3-track");
		const tabId = await enableSite(context, id, "https://site.test/*");
		const status = await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.kind === "track",
		);
		expect(status.subtitles).toMatchObject({ trackKey: L3_TRACK, cues: 5 });
	});
});

test("Л3: реклама поверх главного не сбивает выбор и выключает навигацию", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openSite(context, "/episode/l3-ad");
		const logs: string[] = [];
		page.on("console", (m) => logs.push(m.text()));
		const tabId = await enableSite(context, id, "https://site.test/*");
		const status = await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.kind === "track",
		);
		expect(status.subtitles.videoKey).toBe(L3_KEY);
		await expect
			.poll(() => logs.join("\n"))
			.toContain("реклама: навигация выключена");
		await player.evaluate(() =>
			(window as unknown as { endAd(): void }).endAd(),
		);
		await expect.poll(() => logs.join("\n")).toContain("реклама кончилась");
	});
});

// ───────────────────────── Этап Л4: оверлей и управление в чужом плеере ─────────────────────────

const cueLines = (f: Frame) => f.locator("#words-ex-overlay .lines");

const videoState = (f: Frame) =>
	f
		.locator("video")
		.first()
		.evaluate((v: HTMLVideoElement) => ({
			ms: v.currentTime * 1000,
			paused: v.paused,
		}));

const pauseAt = (f: Frame, ms: number) =>
	f
		.locator("video")
		.first()
		.evaluate((v: HTMLVideoElement, t) => {
			v.pause();
			v.currentTime = t / 1000;
		}, ms);

async function pausedAtEnd(f: Frame, [start, end]: [number, number]) {
	await expect
		.poll(async () => (await videoState(f)).paused, { timeout: 15_000 })
		.toBe(true);
	const { ms } = await videoState(f);
	expect(ms).toBeGreaterThanOrEqual(start);
	expect(ms).toBeLessThanOrEqual(end + 150);
}

const playerKeysOf = (f: Frame) =>
	f.evaluate(() => (window as unknown as { playerKeys: string[] }).playerKeys);

/** Включённый сайт с плеером Л4 и дорожкой в ядре (`translated` — ждать и перевод). */
async function openL4(
	context: BrowserContext,
	id: string,
	path: string,
	translated = false,
) {
	const { page, player } = await openSite(context, path);
	const tabId = await enableSite(context, id, "https://site.test/*");
	await waitStatus(
		context,
		tabId,
		(s) => s.subtitles.kind === "track" && (!translated || s.translated === 5),
	);
	return { page, player, tabId };
}

async function readLocal(context: BrowserContext, key: string) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(async (name) => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: {
					local: { get(k: string): Promise<Record<string, unknown>> };
				};
			};
		};
		return (await chrome.storage.local.get(name))[name];
	}, key);
}

const parentId = (f: Frame, selector: string) =>
	f.evaluate((sel) => document.querySelector(sel)?.parentElement?.id, selector);

test("Л4: video.js — оверлей в корне плеера, кнопка перед полным экраном, субтитры плеера скрыты", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openL4(context, id, "/episode/l4");
		await expect
			.poll(() => parentId(player, "#words-ex-overlay"))
			.toBe("rootVideoEl");
		const button = player.locator("#words-ex-button");
		await expect(button).toHaveCount(1);
		expect(
			await button.evaluate((b) => ({
				parent: b.parentElement?.className ?? "",
				next: b.nextElementSibling?.className ?? "",
			})),
		).toEqual({
			parent: expect.stringContaining("vjs-control-bar"),
			next: expect.stringContaining("vjs-fullscreen-control"),
		});
		await expect(player.locator(".vjs-text-track-display")).toBeHidden();
		await expect(button).toHaveAttribute("data-mode", "hear");

		await button.click();
		await expect(button).toHaveAttribute("data-mode", "off");
		await expect(player.locator(".vjs-text-track-display")).toBeVisible();
		await expect
			.poll(() => readLocal(context, "words-ex:power"))
			.toMatchObject({ on: false });
		await button.click();
		await expect(button).toHaveAttribute("data-mode", "always");
		await expect(player.locator(".vjs-text-track-display")).toBeHidden();
	});
});

test("Л4: клавиши в кадре: ← ↓ → ↑, правый Shift, Пробел; плеер их не получает", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openL4(context, id, "/episode/l4", true);
		await pauseAt(player, 6000);
		await player
			.locator("#rootVideoEl_html5_api")
			.click({ position: { x: 100, y: 100 } });
		const keyboard = player.page().keyboard;

		await keyboard.press("ArrowLeft");
		await expect(cueLines(player)).toHaveText(
			"What are you doing here with them?",
		);
		await pausedAtEnd(player, [5000, 7000]);

		await keyboard.press("ArrowDown");
		await expect(cueLines(player)).toHaveText(
			"What are you doing here with them?",
		);
		await pausedAtEnd(player, [5000, 7000]);

		await keyboard.press("ArrowRight");
		await expect(cueLines(player)).toHaveText(
			"I know we haven't made our first arrest.",
		);
		await pausedAtEnd(player, [9000, 11000]);

		await keyboard.press("ArrowUp");
		await expect(player.getByTestId("translation")).toBeVisible();

		await keyboard.press("ShiftRight");
		await expect
			.poll(async () => (await videoState(player)).paused)
			.toBe(false);
		await expect(cueLines(player)).toHaveCount(0);
		await keyboard.press("ShiftRight");
		await expect.poll(async () => (await videoState(player)).paused).toBe(true);

		await keyboard.press("ArrowLeft");
		await expect(cueLines(player)).toBeVisible();
		await keyboard.press("Space");
		await expect
			.poll(async () => (await videoState(player)).paused)
			.toBe(false);
		await expect(cueLines(player)).toHaveCount(0);

		// < и > — на 5 с и на обычном сайте.
		await keyboard.press("ShiftRight");
		await expect.poll(async () => (await videoState(player)).paused).toBe(true);
		const { ms } = await videoState(player);
		await keyboard.press("Comma");
		await expect
			.poll(async () => Math.round((await videoState(player)).ms))
			.toBe(Math.round(ms) - 5000);

		const keys = await playerKeysOf(player);
		for (const code of [
			"Comma",
			"ArrowLeft",
			"ArrowRight",
			"ArrowDown",
			"ArrowUp",
			"ShiftRight",
			"Space",
		])
			expect(keys).not.toContain(code);
	});
});

test("Э35: на сайте ↑ — прошлая фраза с переводом и та, что говорят сейчас, видео идёт", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openL4(context, id, "/episode/l4", true);
		await pauseAt(player, 7300);
		// Клик по плееру даёт кадру фокус и запускает видео.
		await player
			.locator("#rootVideoEl_html5_api")
			.click({ position: { x: 100, y: 100 } });
		await player
			.locator("video")
			.first()
			.evaluate((v: HTMLVideoElement) => v.play());
		const keyboard = player.page().keyboard;
		await keyboard.press("ArrowUp");
		const live = player.getByTestId("live");
		await expect(cueLines(player)).toHaveText(
			"What are you doing here with them?",
		);
		await expect(player.getByTestId("translation")).toHaveText(
			"ru: What are you doing here with them?",
		);
		await expect(live).toHaveCount(0);
		expect((await videoState(player)).paused).toBe(false);
		await expect(live).toHaveText("I know we haven't made our first arrest.", {
			timeout: 10_000,
		});
		await expect(cueLines(player)).toHaveText(
			"What are you doing here with them?",
		);
		await expect(cueLines(player)).toHaveCount(0, { timeout: 10_000 });
		const { ms, paused } = await videoState(player);
		expect(ms).toBeGreaterThanOrEqual(11_300 - 50);
		expect(paused).toBe(false);

		const keys = await playerKeysOf(player);
		expect(keys).not.toContain("ArrowUp");
	});
});

test("Л4: неизвестный плеер — реплика плеера найдена и спрятана, кнопка плавающая", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openL4(context, id, "/episode/l4-plain");
		await pauseAt(player, 1500);
		await expect(player.locator(".line")).toHaveText("lt was a long day.");
		await expect(player.locator(".subs")).toBeHidden({ timeout: 10_000 });
		await expect(player.locator("video")).toBeVisible();
		expect(await parentId(player, "#words-ex-float")).toBe("wrap");
		expect(await parentId(player, "#words-ex-button")).toBe("words-ex-float");

		await player.locator("video").hover({ position: { x: 300, y: 200 } });
		await expect(player.locator("#words-ex-float")).toHaveCSS("opacity", "1");
		const button = player.locator("#words-ex-button");
		await button.click();
		await expect(button).toHaveAttribute("data-mode", "off");
		await expect(player.locator(".subs")).toBeVisible();
	});
});

test("Л4: родной <track>: showing → hidden, выключение возвращает showing; кнопка — в панели незнакомого плеера", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openL4(context, id, "/episode/l4-track");
		const mode = () =>
			player.evaluate(
				() => document.querySelector("video")?.textTracks[0]?.mode,
			);
		await expect.poll(mode).toBe("hidden");
		// Незнакомый плеер с подписанной кнопкой полного экрана: наша — в его панели, перед ней,
		// значок по соседям: 20 px × 1,1.
		const button = player.locator("#words-ex-button");
		await expect
			.poll(() =>
				button.evaluate((b) => ({
					next: b.nextElementSibling?.id,
					icon: b.querySelector("svg")?.getAttribute("width"),
					height: b.style.height,
				})),
			)
			.toEqual({ next: "fs", icon: "22", height: "40px" });
		await expect(player.locator("#words-ex-float")).toHaveCount(0);
		await button.click();
		await expect(button).toHaveAttribute("data-mode", "off");
		await expect.poll(mode).toBe("showing");
	});
});

for (const [name, path, fsButton, rootId] of [
	["video.js", "/episode/l4", ".vjs-fullscreen-control", "rootVideoEl"],
	["обёртка", "/episode/l4-plain", "#fs", "wrap"],
] as const) {
	test(`Л4: полный экран плеера (${name}): оверлей и кнопка внутри, ← работает, выход возвращает`, async () => {
		await withExtension(BUILD_DIR, async (context, id) => {
			const { player } = await openL4(context, id, path);
			await player.locator(fsButton).click();
			await expect
				.poll(() => player.evaluate(() => !!document.fullscreenElement))
				.toBe(true);
			// fullscreenchange приходит чуть позже самого перехода.
			await expect
				.poll(() =>
					player.evaluate(() => {
						const full = document.fullscreenElement;
						return (
							!!full?.contains(document.querySelector("#words-ex-overlay")) &&
							!!full?.contains(document.querySelector("#words-ex-button"))
						);
					}),
				)
				.toBe(true);

			await pauseAt(player, 6000);
			await player.page().keyboard.press("ArrowLeft");
			await expect(cueLines(player)).toHaveText(
				"What are you doing here with them?",
			);
			await expect(cueLines(player)).toBeVisible();
			await pausedAtEnd(player, [5000, 7000]);

			await player.evaluate(() => document.exitFullscreen());
			await expect
				.poll(() => player.evaluate(() => !!document.fullscreenElement))
				.toBe(false);
			await expect
				.poll(() => parentId(player, "#words-ex-overlay"))
				.toBe(rootId);
		});
	});
}

// ───────────────────────── Этап Л4b: клавиши из других кадров, смена главного кадра ─────────────────────────

const addPlayer = (page: Page, src: string, w = 960, h = 540) =>
	page.evaluate(
		([s, width, height]) =>
			(
				window as unknown as {
					addPlayer(src: string, w: number, h: number): void;
				}
			).addPlayer(s as string, width as number, height as number),
		[src, w, h] as const,
	);

test("Л4: клавиши из верхней страницы идут в главный кадр", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openL4(context, id, "/episode/l4");
		// Верхняя страница узнаёт главный кадр ответом фона на свой отчёт.
		await page.waitForTimeout(500);
		await pauseAt(player, 6000);
		await page.bringToFront();
		await page.locator("h1").click();

		await page.keyboard.press("ArrowLeft");
		await expect(cueLines(player)).toHaveText(
			"What are you doing here with them?",
		);
		await pausedAtEnd(player, [5000, 7000]);
		await page.keyboard.press("Space");
		await expect
			.poll(async () => (await videoState(player)).paused)
			.toBe(false);
		await expect(cueLines(player)).toHaveCount(0);

		expect(
			await page.evaluate(
				() => (window as unknown as { pageKeys: number }).pageKeys,
			),
		).toBe(0);
		expect(await playerKeysOf(player)).toEqual([]);
		expect(await page.evaluate(() => window.scrollY)).toBe(0);

		await page.keyboard.press("e");
		await expect(player.locator("#words-ex-button")).toHaveAttribute(
			"data-temporary",
			"true",
		);
	});
});

test("Л4: iframe, появившийся позже, — сессия в новом кадре", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openSite(context, "/episode/late");
		const tabId = await enableSite(context, id, "https://site.test/*");
		await addPlayer(page, "https://player.test/s/l4");
		const player = await playerOnPage(page);
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		await expect(player.locator("#words-ex-button")).toHaveCount(1);
		await expect(player.locator("#words-ex-overlay")).toHaveCount(1);
		await expect(player.locator(".vjs-text-track-display")).toBeHidden();
	});
});

test("Л4: кадр перестал быть главным — прежний прячется, клавиши идут новому", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const {
			page,
			player: old,
			tabId,
		} = await openL4(context, id, "/episode/l4", true);
		await expect(old.locator("#words-ex-button")).toBeVisible();
		// Статус вкладки теперь пришлёт новый главный кадр, когда получит дорожку.
		await clearStatus(context, tabId);
		// Оба плеера на экране: кадры невидимого видео Chromium отдаёт реже, и пауза опаздывает.
		await page.setViewportSize({ width: 1280, height: 1400 });
		await addPlayer(page, "https://player.test/s/l4-plain", 1200, 675);
		let next: Frame | null = null;
		await expect
			.poll(() => {
				next = page.frame({ url: /player\.test\/s\/l4-plain/ });
				return next !== null;
			})
			.toBe(true);
		const fresh = next as unknown as Frame;
		await expect(fresh.locator("#words-ex-button")).toHaveCount(1, {
			timeout: 15_000,
		});
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");

		await expect(old.locator("#words-ex-overlay")).toBeHidden();
		await expect(old.locator("#words-ex-button")).toBeHidden();
		await expect(old.locator(".vjs-text-track-display")).toBeVisible();

		await pauseAt(fresh, 6000);
		await old
			.locator("#rootVideoEl_html5_api")
			.click({ position: { x: 100, y: 100 } });
		await old.page().keyboard.press("ArrowLeft");
		await expect(cueLines(fresh)).toHaveText(
			"What are you doing here with them?",
		);
		await pausedAtEnd(fresh, [5000, 7000]);
		expect(await playerKeysOf(old)).toEqual([]);
	});
});

// ───────────────────────── Правки Л4 по живой проверке (DECISIONS п. 224) ─────────────────────────

test("Л4: выключено «навсегда», перезагрузка — E включает только это видео", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player, tabId } = await openL4(context, id, "/episode/l4");
		const button = player.locator("#words-ex-button");
		await button.click();
		await expect(button).toHaveAttribute("data-mode", "off");

		await clearStatus(context, tabId);
		await page.reload();
		const fresh = await playerOnPage(page);
		await expect(fresh.locator("#words-ex-button")).toHaveAttribute(
			"data-mode",
			"off",
		);
		// Ключ видео (хеш реплик) источник узнаёт и выключенным: на нём держится E.
		await fresh.waitForTimeout(2000);
		await fresh
			.locator("#rootVideoEl_html5_api")
			.click({ position: { x: 100, y: 100 } });
		await fresh.page().keyboard.press("e");
		await expect(fresh.locator("#words-ex-button")).toHaveAttribute(
			"data-mode",
			"always",
		);
		await expect(fresh.locator("#words-ex-button")).toHaveAttribute(
			"data-temporary",
			"true",
		);
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		// «Навсегда» не тронуто.
		expect(await readLocal(context, "words-ex:power")).toMatchObject({
			on: false,
		});
	});
});

test("Л4: сайт убрал iframe плеера и показал другой — сессия в новом", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, tabId } = await openL4(context, id, "/episode/l4");
		await clearStatus(context, tabId);
		// Как вкладки плееров kinogo: прежний iframe убран, новый того же размера.
		await page.evaluate(() => {
			const w = window as unknown as {
				removePlayer(): void;
				addPlayer(src: string): void;
			};
			w.removePlayer();
			w.addPlayer("https://player.test/s/l4-plain");
		});
		let next: Frame | null = null;
		await expect
			.poll(() => {
				next = page.frame({ url: /player\.test\/s\/l4-plain/ });
				return next !== null;
			})
			.toBe(true);
		const fresh = next as unknown as Frame;
		await expect(fresh.locator("#words-ex-button")).toHaveCount(1, {
			timeout: 15_000,
		});
		await expect(fresh.locator("#words-ex-overlay")).toHaveCount(1);
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
	});
});

// ───────────────────────── Этап Л4c: перевод без ключа через верхнюю страницу ─────────────────────────
// Двойник `/s/l4c`: у кадра плеера подделка переводчика «unavailable» (как Chrome Translator в чужом
// iframe), у верхней страницы `site.test` — своя (localStorage у доменов разный). Подделка пишет
// число переведённых строк на `<html>` того документа, где переводила.

test("Л4c: в чужом iframe переводчика нет — переводит верхняя страница", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openL4(context, id, "/episode/l4c", true);
		expect(await frameLines(page.mainFrame())).toBe(5);
		expect(await frameLines(player)).toBe(0);
		const translation = await readDb(context, "translations", L3_TRANSLATION);
		expect(Object.keys(translation?.byCue ?? {})).toHaveLength(5);

		await pauseAt(player, 6000);
		await player
			.locator("#rootVideoEl_html5_api")
			.click({ position: { x: 100, y: 100 } });
		await player.page().keyboard.press("ArrowLeft");
		await expect(cueLines(player)).toHaveText(
			"What are you doing here with them?",
		);
		await player.page().keyboard.press("ArrowUp");
		await expect(player.getByTestId("translation")).toHaveText(
			"ru: What are you doing here with them?",
		);
	});
});

test("Л4c: пакет скачивается кликом в плеере, качает верхняя страница", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await context.addInitScript(() => {
			if (location.host === "site.test")
				localStorage.setItem("words-ex:fake-translator", "downloadable");
		});
		const { page, player } = await openSite(context, "/episode/l4c");
		const tabId = await enableSite(context, id, "https://site.test/*");
		await expect(player.getByTestId("download")).toBeVisible({
			timeout: 15_000,
		});
		await player.getByTestId("download-start").click();
		await expect(player.getByTestId("download")).toContainText("%");
		await waitStatus(context, tabId, (s) => s.translated === 5);
		expect(await frameLines(page.mainFrame())).toBe(5);
		expect(await frameLines(player)).toBe(0);
	});
});

// Я3: пара едет до верхней страницы — немецкая дорожка в чужом iframe переводится de→ru.
test("Я3: в чужом iframe немецкая дорожка переводится верхней страницей парой de→ru", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { "words-ex:learning": ["de", "en"] });
		const { page, player } = await openSite(context, "/episode/l4c-de");
		const tabId = await enableSite(context, id, "https://site.test/*");
		const deTrack = `${L3_DE_KEY}:de.human`;
		await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.trackKey === deTrack && s.translated === 5,
		);
		expect(await frameLines(page.mainFrame())).toBe(5);
		expect(await frameLines(player)).toBe(0);
		const row = await readDb(
			context,
			"translations",
			`${deTrack}:chrome:de-ru:1`,
		);
		expect(Object.keys(row?.byCue ?? {})).toHaveLength(5);
		expect(Object.values(row?.byCue ?? {})[0]).toMatchObject({
			ru: expect.stringMatching(/^ru: /),
		});
	});
});

// ───────────────────────── Этап Л5: свой файл субтитров, выбор дорожки и сдвиг ─────────────────────────

// Свой файл — дорожка `en.file`, ключ видео — по тексту файла (DECISIONS п. 229).
const L5_SRT = fixture("web-l5-en.srt");
const L5_KEY = `web:${contentKey(parseSubtitleFile(L5_SRT.toString())?.cues ?? [])}`;
const L5_FILE = `${L5_KEY}:en.file`;
const L3_RU_HASH = contentKey(
	parseSubtitleFile(fixture("web-l3-ru.vtt").toString())?.cues ?? [],
);

/** Панель «Серия» на вкладке сайта. */
async function episodePanel(
	context: BrowserContext,
	id: string,
	tabId: number,
) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
	await expect(panel.getByTestId("web-tracks")).toBeVisible();
	return panel;
}

/** Двойник без субтитров: «субтитров нет», затем свой файл из панели и его перевод. */
async function openWithFile(context: BrowserContext, id: string) {
	const { page, player } = await openSite(context, "/episode/l5-none");
	const tabId = await enableSite(context, id, "https://site.test/*");
	await waitStatus(context, tabId, (s) => s.subtitles.kind === "none");
	const panel = await episodePanel(context, id, tabId);
	await panel.getByTestId("web-file-input").setInputFiles({
		name: "ep.srt",
		mimeType: "text/plain",
		buffer: L5_SRT,
	});
	await waitStatus(
		context,
		tabId,
		(s) => s.subtitles.trackKey === L5_FILE && s.translated === 5,
	);
	return { page, player, tabId, panel };
}

/** Привязки страниц (`storage.local`, п. 227): единственная запись. */
async function onlyPin(context: BrowserContext) {
	const pins = (await readLocal(context, "words-ex:web-pins")) as
		| Record<string, { offsetMs?: number; file?: { name: string } }>
		| undefined;
	const values = Object.values(pins ?? {});
	return values.length === 1 ? values[0] : undefined;
}

test("Л5: двойник без субтитров + свой файл → плашка и перевод", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openWithFile(context, id);
		expect(await frameLines(player)).toBe(5);
		await expect
			.poll(() => readDb(context, "tracks", L5_FILE))
			.toMatchObject({ trackId: "en.file", kind: "file" });

		await pauseAt(player, 6000);
		await player
			.locator("#rootVideoEl_html5_api")
			.click({ position: { x: 100, y: 100 } });
		await player.page().keyboard.press("ArrowLeft");
		await expect(cueLines(player)).toHaveText("Where were you last night?");
	});
});

test("Л5: свой файл переживает перезагрузку", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, tabId, panel } = await openWithFile(context, id);
		await expect(panel.getByTestId("web-file")).toContainText("ep.srt");
		await clearStatus(context, tabId);
		await page.reload();
		await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.trackKey === L5_FILE && s.translated === 5,
		);
		// Перевод — из кэша: кадр сам ничего не переводил.
		expect(await frameLines(await playerOnPage(page))).toBe(0);
	});
});

test("Л5: файл перетаскиванием на видео", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openSite(context, "/episode/l5-none");
		const tabId = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "none");
		await player.evaluate((text) => {
			const video = document.getElementById("rootVideoEl_html5_api");
			const data = new DataTransfer();
			data.items.add(new File([text], "ep.srt", { type: "text/plain" }));
			for (const type of ["dragover", "drop"])
				video?.dispatchEvent(
					new DragEvent(type, {
						bubbles: true,
						cancelable: true,
						dataTransfer: data,
					}),
				);
		}, L5_SRT.toString());
		await waitStatus(context, tabId, (s) => s.subtitles.trackKey === L5_FILE);
	});
});

test("Л5: выбор дорожки в панели запоминается", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page } = await openSite(context, "/episode/l3-track");
		const tabId = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, tabId, (s) => s.subtitles.trackKey === L3_TRACK);
		const panel = await episodePanel(context, id, tabId);
		const select = panel.getByTestId("web-track-select");
		await expect(select.locator(`option[value="${L3_RU_HASH}"]`)).toHaveCount(
			1,
		);

		await select.selectOption(L3_RU_HASH);
		await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.videoKey === `web:${L3_RU_HASH}`,
		);
		await expect(select).toHaveValue(L3_RU_HASH);

		await clearStatus(context, tabId);
		await page.reload();
		await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.videoKey === `web:${L3_RU_HASH}`,
		);

		await expect(select).toHaveValue(L3_RU_HASH);
		await select.selectOption("auto");
		await waitStatus(context, tabId, (s) => s.subtitles.videoKey === L3_KEY);
	});
});

test("Л5: сдвиг кнопками и «эта реплика звучит сейчас»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player, panel } = await openWithFile(context, id);
		const value = panel.getByTestId("web-offset");
		await expect(value).toHaveText("0 s");
		await panel.getByTestId("web-offset-later").click();
		await expect(value).toHaveText("+0.5 s");
		await panel.getByTestId("web-offset-later").click();
		await expect(value).toHaveText("+1.0 s");
		await expect
			.poll(async () => (await onlyPin(context))?.offsetMs)
			.toBe(1000);
		await panel.getByTestId("web-offset-earlier").click();
		await expect(value).toHaveText("+0.5 s");
		await panel.getByTestId("web-offset-reset").click();
		await expect(value).toHaveText("0 s");

		await pauseAt(player, 9500);
		await panel.getByTestId("web-align-open").click();
		await panel
			.getByTestId("web-align-cue")
			.filter({ hasText: "Where were you last night?" })
			.click();
		await expect
			.poll(async () => (await onlyPin(context))?.offsetMs ?? 0)
			.toBeGreaterThanOrEqual(4450);
		expect((await onlyPin(context))?.offsetMs ?? 0).toBeLessThanOrEqual(4550);
		await expect(value).toHaveText("+4.5 s");
		// Файл в привязке остался: сдвиг его не трогает.
		expect((await onlyPin(context))?.file?.name).toBe("ep.srt");
	});
});

test("Л5: быстрые клики по сдвигу не теряются", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { panel } = await openWithFile(context, id);
		// Клики в одном такте: ответ вкладки на первый до панели ещё не дошёл.
		const clicks = (...buttons: ("earlier" | "later" | "reset")[]) =>
			panel.evaluate((names) => {
				for (const name of names)
					document
						.querySelector<HTMLElement>(`[data-testid="web-offset-${name}"]`)
						?.click();
			}, buttons);
		const value = panel.getByTestId("web-offset");
		await clicks("later", "later", "later", "later", "later");
		await expect(value).toHaveText("+2.5 s");
		await clicks("earlier", "later", "earlier", "earlier");
		await expect(value).toHaveText("+1.5 s");
		await clicks("reset", "earlier", "earlier");
		await expect(value).toHaveText("−1.0 s");

		// То же число — в привязке страницы и в записи видео: из неё сдвиг берёт экспорт.
		await expect
			.poll(async () => (await onlyPin(context))?.offsetMs)
			.toBe(-1000);
		await expect
			.poll(() => readDb(context, "videos", L5_KEY))
			.toMatchObject({ offsetMs: -1000 });
	});
});

// Этап Л6a: название в Words, имена файлов и колод, сдвиг в экспорте.

/** Сайт включён, дорожка Л3 переведена, панель «Серия» открыта. */
async function openTranslated(
	context: BrowserContext,
	id: string,
	path = "/episode/l3",
) {
	const { page, player } = await openSite(context, path);
	const tabId = await enableSite(context, id, "https://site.test/*");
	await waitStatus(
		context,
		tabId,
		(s) => s.subtitles.trackKey === L3_TRACK && s.translated === 5,
	);
	const panel = await episodePanel(context, id, tabId);
	return { page, player, tabId, panel };
}

test("Л6a: экспорт субтитров — имя файла по сериалу и серии из заголовка", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { panel } = await openTranslated(context, id);
		await expect(panel.getByTestId("web-names-deck")).toHaveText(
			"Deck: Декстер › S01E01",
		);
		await expect(panel.getByTestId("subtitles-file")).toHaveText(
			"Декстер S01E01.en-ru.srt",
		);
		await spyDownloads(panel);
		await panel.getByTestId("subtitles-button").click();
		await expect
			.poll(async () => (await readDownloads(panel)).map((f) => f.name))
			.toEqual(["Декстер S01E01.en-ru.srt"]);
	});
});

test("Л6a: фильм — колода и файл по названию страницы", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { panel } = await openTranslated(context, id, "/episode/l6-movie");
		await expect(panel.getByTestId("web-names-deck")).toHaveText(
			"Deck: Мачо и ботан",
		);
		await expect(panel.getByTestId("subtitles-file")).toHaveText(
			"Мачо и ботан.en-ru.srt",
		);
	});
});

test("Л6a: правка названия в панели — колода и имя файла, переживает перезагрузку", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, tabId, panel } = await openTranslated(context, id);
		await panel.getByTestId("web-names-head").click();
		await panel.getByTestId("web-names-show").fill("Dexter");
		await panel.getByTestId("web-names-season").fill("1");
		await panel.getByTestId("web-names-episode").fill("2");
		await expect(panel.getByTestId("web-names-deck")).toHaveText(
			"Deck: Dexter › S01E02",
		);
		await panel.getByTestId("web-names-save").click();
		await expect(panel.getByTestId("subtitles-file")).toHaveText(
			"Dexter S01E02.en-ru.srt",
		);
		await expect(panel.getByTestId("episode-title")).toContainText(
			"Dexter · S01E02",
		);
		const edited = { show: "Dexter", season: 1, episode: 2, edited: true };
		await expect
			.poll(() => readDb(context, "videos", L3_KEY))
			.toMatchObject(edited);

		// Заголовок страницы «Декстер 1 сезон 1 серия» правку не затирает.
		await clearStatus(context, tabId);
		await page.reload();
		await waitStatus(context, tabId, (s) => s.subtitles.trackKey === L3_TRACK);
		// Статус после перезагрузки — уже после нового `openVideo` (`deliver` ждёт его).
		expect(await readDb(context, "videos", L3_KEY)).toMatchObject(edited);

		// Сериал без серии — сохранить нельзя.
		await panel.getByTestId("web-names-episode").fill("");
		await expect(panel.getByTestId("web-names-save")).toBeDisabled();
		await expect(panel.getByTestId("web-names-deck")).toHaveText(
			"Enter the episode number",
		);
	});
});

test("Л6a: сдвиг попадает в экспорт субтитров", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { panel } = await openWithFile(context, id);
		await panel.getByTestId("web-offset-later").click();
		await panel.getByTestId("web-offset-later").click();
		await expect(panel.getByTestId("web-offset")).toHaveText("+1.0 s");
		await expect
			.poll(() => readDb(context, "videos", L5_KEY))
			.toMatchObject({ offsetMs: 1000 });
		await spyDownloads(panel);
		await panel.getByTestId("subtitles-format-srt").check();
		await panel.getByTestId("subtitles-lang-orig").check();
		await panel.getByTestId("subtitles-button").click();
		await expect.poll(async () => (await readDownloads(panel)).length).toBe(1);
		const [file] = await readDownloads(panel);
		expect(file?.text).toContain(
			"1\n00:00:02,000 --> 00:00:04,000\nNobody told me about the meeting.",
		);
	});
});

// Этап Л6b: «Собрать аудио» и плашка конца серии в кадре плеера; пакет в Words через мост.

const SECOND_CUE = "What are you doing here with them?";

/** «Не расслышал» на второй реплике (5–7 с): ← в «на слух» — запись в дневнике и пауза в конце. */
async function peekSecond(player: Frame, context: BrowserContext) {
	await pauseAt(player, 6000);
	await player
		.locator("video")
		.first()
		.click({ position: { x: 100, y: 100 } });
	await player.page().keyboard.press("ArrowLeft");
	await expect(cueLines(player)).toHaveText(SECOND_CUE);
	await pausedAtEnd(player, [5000, 7000]);
	await expect.poll(async () => (await readPeeks(context)).length).toBe(1);
}

/** Сбор из панели «Серия»: одна фраза без звука → «Собрать аудио» → клип в БД. */
async function collectOne(
	context: BrowserContext,
	id: string,
	page: Page,
	tabId: number,
) {
	await useTone(context);
	const panel = await episodePanel(context, id, tabId);
	await expect(panel.getByTestId("collect-missing")).toHaveText("No audio: 1");
	await expect(panel.getByTestId("collect-button")).toBeEnabled({
		timeout: 10_000,
	});
	await panel.getByTestId("collect-button").click();
	await page.bringToFront();
	await expect
		.poll(async () => (await readAudio(context)).length, { timeout: 60_000 })
		.toBe(1);
	await panel.bringToFront();
	await expect(panel.getByTestId("collect-progress")).toContainText(
		"Collected 1 of 1, failed 0",
	);
	return panel;
}

test("Л6b: «Собрать аудио» на сайте — клип фразы в БД, видео на месте", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { page, player, tabId } = await openL4(
				context,
				id,
				"/episode/l3",
				true,
			);
			await peekSecond(player, context);
			const origin = (await videoState(player)).ms;
			await collectOne(context, id, page, tabId);
			const [clip] = await readAudio(context);
			expect(clip?.seconds).toBeGreaterThan(1.5);
			expect(clip?.seconds).toBeLessThan(3);
			const [peek] = await readPeeks(context);
			expect(peek?.audioKey).toBe(clip?.id);
			// В конце видео встаёт на паузу на прежнем месте.
			await expect
				.poll(async () => (await videoState(player)).paused)
				.toBe(true);
			expect(Math.abs((await videoState(player)).ms - origin)).toBeLessThan(
				300,
			);
		},
		"",
		AUTOPLAY,
	);
});

test("Л6b: пакет в Words — колода «Декстер › S01E01 · на слух», источник со ссылкой на страницу", async () => {
	test.setTimeout(90_000);
	await withBridge(
		BUILD_DIR,
		async (context, id, bridge) => {
			const { page, player, tabId } = await openL4(
				context,
				id,
				"/episode/l3",
				true,
			);
			await peekSecond(player, context);
			await collectOne(context, id, page, tabId);
			await expect
				.poll(() => inboxFiles(bridge.dataDir), { timeout: 30_000 })
				.toHaveLength(1);
			const [name] = inboxFiles(bridge.dataDir);
			const { manifest } = packEntries(bridge.dataDir, name ?? "");
			const parent = manifest.decks.find((d) => d.name === "Декстер");
			const hear = manifest.decks.find((d) => d.name === "S01E01 · на слух");
			expect(parent).toBeTruthy();
			expect(hear?.parentID).toBe(parent?.id);
			const phrase = manifest.entries.find((e) => e.kind === "phrase");
			expect(phrase?.term).toBe(SECOND_CUE);
			expect(phrase?.audio?.file).toMatch(/^Media\//);
			expect(phrase?.source).toEqual({
				label: "Декстер S01E01 · 0:05",
				url: "https://site.test/episode/l3",
			});
		},
		{
			snapshot: bridgeSnapshot([], "2026-11-04T10:00:00Z"),
			args: AUTOPLAY,
		},
	);
});

test("Л6b: конец серии — «Save audio to Words?» в кадре плеера, Record пишет клип", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { player } = await openL4(context, id, "/episode/l3", true);
			await peekSecond(player, context);
			await useTone(context);
			const prompt = player.getByTestId("audio-prompt");
			await expect(prompt).toHaveCount(0);
			await player
				.locator("#rootVideoEl_html5_api")
				.evaluate((v: HTMLVideoElement) => {
					v.currentTime = Math.max(0, v.duration - 2);
					void v.play();
				});
			await expect(prompt).toContainText("Save audio for 1 phrase to Words?", {
				timeout: 10_000,
			});
			// Значок записи (Л6c): свёрнут, с числом фраз.
			await expect(prompt).toHaveAttribute("data-open", "false");
			await expect(player.getByTestId("audio-prompt-count")).toHaveText("1");
			// Значок свёрнут (Л6c): клик раскрывает вопрос.
			await player.getByTestId("audio-prompt").click();
			await player.getByTestId("audio-prompt-record").click();
			await expect(player.getByTestId("audio-prompt-done")).toHaveText(
				"Audio sent to Words ✓",
				{ timeout: 60_000 },
			);
			expect((await readAudio(context)).length).toBe(1);
		},
		"",
		AUTOPLAY,
	);
});

// Dia (ручная проверка Л6): права на `tabCapture` клавиша не даёт, а «поделиться вкладкой» в чужом
// iframe запрещено (`display-capture`) — запрос делает верхняя страница, кольцо живёт там.
test("Л6b: без права на запись Record в кадре плеера пишет звук через «поделиться вкладкой» верхней страницы", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { player } = await openL4(context, id, "/episode/l3", true);
			await peekSecond(player, context);
			// Звук вкладки: видео двойника немое — тон из кадра плеера.
			await player.evaluate(() => {
				const ctx = new AudioContext();
				const osc = ctx.createOscillator();
				osc.connect(ctx.destination);
				osc.start();
				void ctx.resume();
			});
			await player
				.locator("#rootVideoEl_html5_api")
				.evaluate((v: HTMLVideoElement) => {
					v.currentTime = Math.max(0, v.duration - 2);
					void v.play();
				});
			await expect(player.getByTestId("audio-prompt")).toContainText(
				"Save audio for 1 phrase to Words?",
				{ timeout: 10_000 },
			);
			// Значок свёрнут (Л6c): клик раскрывает вопрос.
			await player.getByTestId("audio-prompt").click();
			await player.getByTestId("audio-prompt-record").click();
			await expect(player.getByTestId("audio-prompt-done")).toHaveText(
				"Audio sent to Words ✓",
				{ timeout: 60_000 },
			);
			await expect(player.getByTestId("audio-prompt-shortcut")).toHaveCount(0);
			expect((await readAudio(context)).length).toBe(1);
		},
		"",
		[...AUTOPLAY, TAB_SHARE],
	);
});

test("Л6b: кадр перестал быть главным — сбор ведёт только главный", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const {
				page,
				player: old,
				tabId,
			} = await openL4(context, id, "/episode/l4", true);
			await pauseAt(old, 1000);
			await clearStatus(context, tabId);
			await page.setViewportSize({ width: 1280, height: 1400 });
			await addPlayer(page, "https://player.test/s/l4-plain", 1200, 675);
			let next: Frame | null = null;
			await expect
				.poll(() => {
					next = page.frame({ url: /player\.test\/s\/l4-plain/ });
					return next !== null;
				})
				.toBe(true);
			const fresh = next as unknown as Frame;
			await expect(fresh.locator("#words-ex-button")).toHaveCount(1, {
				timeout: 15_000,
			});
			await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
			await expect(old.locator("#words-ex-overlay")).toBeHidden();

			await peekSecond(fresh, context);
			await collectOne(context, id, page, tabId);
			// Прежний кадр видео не трогал: сбор шёл в новом главном.
			const before = await videoState(old);
			expect(before.paused).toBe(true);
			expect(Math.abs(before.ms - 1000)).toBeLessThan(100);
		},
		"",
		AUTOPLAY,
	);
});

/** Насколько середина `locator` по высоте ниже середины `selector`, px. */
async function centerGap(
	frame: Frame,
	selector: string,
	locator: ReturnType<Frame["locator"]>,
): Promise<number> {
	const a = await frame.locator(selector).boundingBox();
	const b = await locator.boundingBox();
	if (!a || !b) return Number.NaN;
	return Math.round(b.y + b.height / 2 - (a.y + a.height / 2));
}

test("Л6c: незнакомый плеер — кнопка сбоку посередине; «–» сворачивает в язычок, он переживает перезагрузку, клик возвращает", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { page, player } = await openL4(context, id, "/episode/l4-plain");
		const float = player.locator("#words-ex-float");
		await expect(float).toHaveAttribute("data-collapsed", "false");
		expect(Math.abs(await centerGap(player, "#wrap", float))).toBeLessThan(2);
		await player.locator("video").hover({ position: { x: 300, y: 200 } });
		await float.hover();
		await player.locator("#words-ex-float-hide").click();
		await expect(float).toHaveAttribute("data-collapsed", "true");
		await expect(player.locator("#words-ex-button")).toBeHidden();
		await expect
			.poll(() => readLocal(context, "words-ex:side-hidden:site.test"))
			.toBe(true);

		await page.reload();
		const again = await playerFrame(page);
		const tab = again.locator("#words-ex-float");
		await expect(tab).toHaveAttribute("data-collapsed", "true", {
			timeout: 15_000,
		});
		await expect(again.locator("#words-ex-button")).toBeHidden();
		await again.locator("video").hover({ position: { x: 300, y: 200 } });
		await tab.click();
		await expect(tab).toHaveAttribute("data-collapsed", "false");
		await expect(again.locator("#words-ex-button")).toBeVisible();
		await expect
			.poll(() => readLocal(context, "words-ex:side-hidden:site.test"))
			.toBe(false);
	});
});

test("Э33: «–» боковой кнопки не пропадает под мышью, когда плеер меняет разметку", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openL4(context, id, "/episode/l4-plain");
		const float = player.locator("#words-ex-float");
		const minus = player.locator("#words-ex-float-hide");
		// Плеер добавил элемент: наблюдатель кнопки сработал, два кадра прошли.
		const redraw = () =>
			player.evaluate(async () => {
				document.querySelector("#wrap")?.append(document.createElement("i"));
				for (let i = 0; i < 2; i++)
					await new Promise((done) => requestAnimationFrame(done));
			});
		const away = () =>
			player.locator("video").hover({ position: { x: 300, y: 200 } });
		await away();
		await float.hover();
		await expect(minus).toBeVisible();
		await redraw();
		await expect(minus).toBeVisible({ timeout: 500 });
		const box = await minus.boundingBox();
		expect([box?.width, box?.height]).toEqual([24, 24]);

		// Мышь ушла — «–» нет, и смена разметки его не возвращает.
		await away();
		await expect(minus).toBeHidden();
		await redraw();
		await expect(minus).toBeHidden();

		// Плеер нарисовал свою панель под мышью, кнопка ушла в неё и вернулась: «–» не залип.
		await float.hover();
		await expect(minus).toBeVisible();
		await player.evaluate(() => {
			const fs = document.createElement("button");
			fs.id = "late-fs";
			fs.title = "Fullscreen";
			fs.textContent = "fs";
			const bar = document.createElement("div");
			bar.id = "late-bar";
			bar.style.cssText =
				"position:absolute;left:0;bottom:0;z-index:9;display:flex";
			bar.append(fs);
			document.querySelector("#wrap")?.append(bar);
		});
		await expect(float).toHaveCount(0);
		await away();
		await player.evaluate(() => document.querySelector("#late-bar")?.remove());
		await expect(float).toHaveCount(1);
		await expect(minus).toBeHidden();

		// Подсказка — на языке интерфейса.
		await expect(minus).toHaveAttribute("title", "Hide button");
		await storeSettings(context, { "words-ex:ui-lang": "ru" });
		await expect(minus).toHaveAttribute("title", "Скрыть кнопку");

		await float.hover();
		await redraw();
		await minus.click();
		await expect(float).toHaveAttribute("data-collapsed", "true");
		await expect(minus).toBeHidden();
	});
});

test("Л6c: значок записи — под боковой кнопкой, свёрнутой кнопке — на её месте", async () => {
	test.setTimeout(90_000);
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const { player } = await openL4(context, id, "/episode/l4-plain", true);
			await peekSecond(player, context);
			await player
				.locator("video")
				.first()
				.evaluate((v: HTMLVideoElement) => {
					v.currentTime = Math.max(0, v.duration - 2);
					void v.play();
				});
			const prompt = player.getByTestId("audio-prompt");
			await expect(prompt).toHaveAttribute("data-open", "false", {
				timeout: 10_000,
			});
			await expect(player.getByTestId("audio-prompt-count")).toHaveText("1");
			const float = player.locator("#words-ex-float");
			await expect
				.poll(() => centerGap(player, "#words-ex-float", prompt))
				.toBe(48);
			// Кнопку свернули — значок поднимается на её место.
			await player.locator("video").hover({ position: { x: 300, y: 200 } });
			await float.hover();
			await player.locator("#words-ex-float-hide").click();
			await expect.poll(() => centerGap(player, "#wrap", prompt)).toBe(0);
			// Наведение раскрывает вопрос.
			await prompt.hover();
			await expect(prompt).toHaveAttribute("data-open", "true");
			await expect(player.getByTestId("audio-prompt-record")).toBeVisible();
		},
		"",
		AUTOPLAY,
	);
});

// ───────────────────────── Правки 28.11.2026 (п. 247): myflixerz ─────────────────────────

async function setLocal(context: BrowserContext, key: string, value: unknown) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate(
		async ([name, data]) => {
			const { chrome } = globalThis as unknown as {
				chrome: {
					storage: {
						local: { set(v: Record<string, unknown>): Promise<void> };
					};
				};
			};
			await chrome.storage.local.set({ [name as string]: data });
		},
		[key, value] as const,
	);
}

for (const [name, path, bar] of [
	["video.js", "/episode/l4", ".vjs-control-bar"],
	["незнакомый с подписанной кнопкой", "/episode/l4-track", ".bar"],
] as const) {
	test(`п. 247: свёрнутый на сайте язычок не прячет кнопку в панели плеера (${name})`, async () => {
		await withExtension(BUILD_DIR, async (context, id) => {
			await setLocal(context, "words-ex:side-hidden:site.test", true);
			const { player } = await openL4(context, id, path);
			const button = player.locator(`${bar} #words-ex-button`);
			await expect(button).toBeVisible();
			await expect(player.locator("#words-ex-float")).toHaveCount(0);
		});
	});
}

for (const kind of ["fetch", "xhr"] as const) {
	test(`п. 247: одноразовые субтитры по адресу без расширения (${kind}) — текст из ответа плеера`, async () => {
		await withExtension(BUILD_DIR, async (context, id) => {
			const { player } = await openSite(context, `/episode/l7-${kind}`);
			const tabId = await enableSite(context, id, "https://site.test/*");
			// Человек выбирает English в меню плеера уже после включения Words EX.
			await player.waitForTimeout(1500);
			await player.evaluate(() =>
				(window as unknown as { loadSubs(): void }).loadSubs(),
			);
			const status = await waitStatus(
				context,
				tabId,
				(s) => s.subtitles.kind === "track",
			);
			expect(status.subtitles.kind).toBe("track");
			// Файл отдан один раз — второй запрос получил бы 404.
			expect(onceServed).toBe(1);
		});
	});
}

test("п. 247: в панели без полей (кнопки 23×16, как у dexterfan) значок во всю высоту соседей", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const { player } = await openL4(context, id, "/episode/l4");
		const icon = player.locator(".vjs-control-bar #words-ex-button svg");
		await expect(icon).toBeVisible();
		// Обычная панель 30 px: значок не во всю высоту кнопки.
		expect(Number(await icon.getAttribute("height"))).toBeLessThan(30);
		await player.evaluate(() => {
			const bar = document.querySelector<HTMLElement>(".vjs-control-bar");
			if (bar) bar.style.height = "16px";
			for (const b of document.querySelectorAll<HTMLElement>(
				".vjs-control-bar .vjs-control:not(#words-ex-button)",
			)) {
				b.style.height = "16px";
				b.style.width = "23px";
				b.style.padding = "0";
			}
		});
		// ResizeObserver подгоняет значок под новую кнопку полного экрана.
		await expect
			.poll(async () => Number(await icon.getAttribute("height")))
			.toBeGreaterThanOrEqual(16);
	});
});

// ───────────────────────── Этап Л8a: разведчик и кнопка-предложение (DECISIONS п. 248) ─────────────────────────

/** Запись в `storage.local` до открытия страницы. */
async function writeLocal(
	context: BrowserContext,
	values: Record<string, unknown>,
) {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	await worker.evaluate(async (items) => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				storage: { local: { set(v: Record<string, unknown>): Promise<void> } };
				scripting: {
					getRegisteredContentScripts(f: { ids: string[] }): Promise<unknown[]>;
				};
			};
		};
		await chrome.storage.local.set(items);
		// Разведчик регистрируется при запуске фона: страница не должна его обогнать.
		for (let i = 0; i < 50; i++) {
			const list = await chrome.scripting.getRegisteredContentScripts({
				ids: ["words-ex-scout"],
			});
			if (list.length) break;
			await new Promise((r) => setTimeout(r, 100));
		}
	}, values);
}

/** Ролик двойника короткий (около 20 с): порог разведчика — ниже. */
const SCOUT_SHORT = {
	"words-ex:scout-limits": { longSec: 10, shortSec: 10 },
};

const OFFER_TITLE = "Turn on Words EX on this site";

const buttonOf = (f: Frame) => f.locator("#words-ex-button");

async function expectOffer(f: Frame) {
	await expect(buttonOf(f)).toHaveCount(1, { timeout: 15_000 });
	await expect(buttonOf(f)).toHaveAttribute("data-mode", "off");
	await expect(buttonOf(f)).toHaveAttribute("title", OFFER_TITLE);
}

/** Сколько кнопок Words EX во всей вкладке. */
const buttonsIn = async (page: Page) => {
	let count = 0;
	for (const f of page.frames())
		count += await f
			.locator("#words-ex-button")
			.count()
			.catch(() => 0);
	return count;
};

test("Л8: длинное видео на незнакомом сайте — в плеере выключенная кнопка, включений нет", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await writeLocal(context, SCOUT_SHORT);
		const subtitles: string[] = [];
		context.on("request", (r) => {
			if (r.url().includes("/subtitles/")) subtitles.push(r.url());
		});
		const { page, player } = await openSite(context, "/episode/l4");
		const tabId = await tabIdByUrl(context, "https://site.test/*");
		await expectOffer(player);
		// Кнопка — в панели плеера, перед полным экраном.
		expect(
			await player.evaluate(
				() =>
					document.querySelector(".vjs-fullscreen-control")
						?.previousElementSibling?.id,
			),
		).toBe("words-ex-button");
		await page.waitForTimeout(2500);
		for (const f of [page.mainFrame(), player]) {
			await expect(f.locator("#words-ex-overlay")).toHaveCount(0);
			// Перехвата ответов плеера нет.
			expect(
				await f.evaluate(
					() => (window as { __wordsExHook?: unknown }).__wordsExHook,
				),
			).toBeUndefined();
			// От расширения на странице только кнопка и её плашка.
			expect(
				await f.evaluate(() =>
					[...document.querySelectorAll("[id^=words-ex]")]
						.map((el) => el.id)
						.filter(
							(id) =>
								!["words-ex-button", "words-ex-controls"].includes(id) &&
								!id.startsWith("words-ex-gray"),
						),
				),
			).toEqual([]);
			expect(
				await f.evaluate(() =>
					Object.keys(document.documentElement.dataset).filter((k) =>
						k.startsWith("wordsEx"),
					),
				),
			).toEqual([]);
		}
		await expect(page.locator("#words-ex-button")).toHaveCount(0);
		// Файлы просил только сам плеер, по разу.
		expect(subtitles.sort()).toEqual([
			"https://player.test/subtitles/l3_en.vtt",
			"https://player.test/subtitles/l3_ru.vtt",
		]);
		await expect(player.locator(".vjs-text-track-display")).toBeVisible();
		expect(await readLocal(context, "words-ex:web-sites")).toBeUndefined();
		expect(await tabStatus(context, tabId)).toBeUndefined();
	});
});

test("Л8: в предложении клавиши остаются сайту", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await writeLocal(context, {
			...SCOUT_SHORT,
			"words-ex:power": { on: true, mode: "hear", at: 1 },
		});
		const { page, player } = await openSite(context, "/episode/l4");
		await expectOffer(player);
		await pauseAt(player, 6000);
		await player
			.locator("#rootVideoEl_html5_api")
			.click({ position: { x: 100, y: 100 } });
		for (const key of ["ArrowLeft", "Space", "e"])
			await page.keyboard.press(key);
		await expect
			.poll(() => playerKeysOf(player))
			.toEqual(["ArrowLeft", "Space", "KeyE"]);
		expect(Math.round((await videoState(player)).ms)).toBe(6000);
		await expectOffer(player);
		// Из верхней страницы клавиши в плеер тоже не уходят.
		await page.locator("h1").click();
		for (const key of ["ArrowLeft", "e"]) await page.keyboard.press(key);
		expect(
			await page.evaluate(
				() => (window as unknown as { pageKeys: number }).pageKeys,
			),
		).toBe(2);
	});
});

test("Л8: нажатие включает без перезагрузки", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await writeLocal(context, SCOUT_SHORT);
		const { page, player } = await openSite(context, "/episode/l4");
		await expectOffer(player);
		// Скрипт страницы сам кнопку не нажмёт.
		await player.evaluate(() =>
			(document.querySelector("#words-ex-button") as HTMLElement).click(),
		);
		await page.waitForTimeout(500);
		expect(await readLocal(context, "words-ex:web-sites")).toBeUndefined();

		const tabId = await tabIdByUrl(context, "https://site.test/*");
		await buttonOf(player).click();
		await waitStatus(context, tabId, (s) => s.translated === 5);
		expect(await readLocal(context, "words-ex:web-sites")).toEqual([
			"site.test",
		]);
		expect(await readLocal(context, "words-ex:power")).toMatchObject({
			on: true,
		});
		expect(await buttonsIn(page)).toBe(1);
		await expect(buttonOf(player)).toHaveAttribute("data-mode", "hear");
		await expect(player.locator("#words-ex-overlay")).toHaveCount(1);
		await expect(player.locator("#words-ex-controls")).toHaveCount(1);
		await expect(player.locator(".vjs-text-track-display")).toBeHidden();
		expect(await frameLines(player)).toBe(5);
	});
});

test("Л8: новый домен — кнопка сама, перевод из кэша", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await writeLocal(context, SCOUT_SHORT);
		await openSite(context, "/episode/l3");
		const first = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, first, (s) => s.translated === 5);

		const { player: mirror } = await openSite(
			context,
			"/watch/1",
			"https://mirror.test",
		);
		const second = await tabIdByUrl(context, "https://mirror.test/*");
		await expectOffer(mirror);
		await mirror.locator("video").first().hover();
		await buttonOf(mirror).click();
		const status = await waitStatus(
			context,
			second,
			(s) => s.subtitles.kind === "track" && s.translated === 5,
		);
		expect(status.subtitles.videoKey).toBe(L3_KEY);
		expect(await frameLines(mirror)).toBe(0);
		expect(await readLocal(context, "words-ex:web-sites")).toEqual([
			"site.test",
			"mirror.test",
		]);
	});
});

test("Л8: после включения перезагрузка — сессия сразу", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await writeLocal(context, SCOUT_SHORT);
		const { page, player } = await openSite(context, "/episode/l4");
		const tabId = await tabIdByUrl(context, "https://site.test/*");
		await expectOffer(player);
		await buttonOf(player).click();
		await waitStatus(context, tabId, (s) => s.translated === 5);
		await clearStatus(context, tabId);
		// Разведчик выключен: сессию поднимает регистрация включённого сайта.
		await writeLocal(context, { "words-ex:auto-find": false });
		await page.reload();
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		const fresh = await playerOnPage(page);
		await expect(buttonOf(fresh)).toHaveAttribute("data-mode", "hear");
		expect(await buttonsIn(page)).toBe(1);
	});
});

test("Л8: короткое видео — кнопки нет, ручной путь работает", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		// Пороги боевые: ролик двойника короче 60 с.
		await writeLocal(context, {});
		const { page, player } = await openSite(context, "/episode/l4");
		await page.waitForTimeout(3000);
		expect(await buttonsIn(page)).toBe(0);
		await expect(player.locator("#words-ex-controls")).toHaveCount(0);
		const tabId = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		await expect(buttonOf(player)).toHaveAttribute("data-mode", "hear");
	});
});

test("Л8: предложение стоит, сайт включили панелью — сессия вместо предложения", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await writeLocal(context, SCOUT_SHORT);
		const { page, player } = await openSite(context, "/episode/l4");
		await expectOffer(player);
		const tabId = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		await expect(buttonOf(player)).toHaveAttribute("data-mode", "hear");
		expect(await buttonsIn(page)).toBe(1);
	});
});

test("Л8: iframe, появившийся позже, — предложение в новом кадре", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await writeLocal(context, SCOUT_SHORT);
		const { page } = await openSite(context, "/episode/late");
		await page.waitForTimeout(500);
		await addPlayer(page, "https://player.test/s/l4");
		const player = await playerOnPage(page);
		await expectOffer(player);
		expect(await buttonsIn(page)).toBe(1);
		const tabId = await tabIdByUrl(context, "https://site.test/*");
		await buttonOf(player).click();
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		expect(await buttonsIn(page)).toBe(1);
	});
});

test("Л8: кадр перестал быть главным — предложение переезжает, кнопка всегда одна", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await writeLocal(context, SCOUT_SHORT);
		const { page, player: old } = await openSite(context, "/episode/l4");
		await expectOffer(old);
		await page.setViewportSize({ width: 1280, height: 1400 });
		await addPlayer(page, "https://player.test/s/l4-plain", 1200, 675);
		let next: Frame | null = null;
		await expect
			.poll(() => {
				next = page.frame({ url: /player\.test\/s\/l4-plain/ });
				return next !== null;
			})
			.toBe(true);
		const fresh = next as unknown as Frame;
		await expectOffer(fresh);
		await expect(buttonOf(old)).toHaveCount(0);
		await expect(old.locator("#words-ex-controls")).toHaveCount(0);
		expect(await buttonsIn(page)).toBe(1);
		const tabId = await tabIdByUrl(context, "https://site.test/*");
		await fresh.locator("video").hover();
		await buttonOf(fresh).click();
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		expect(await buttonsIn(page)).toBe(1);
		await expect(fresh.locator("#words-ex-overlay")).toHaveCount(1);
		await expect(old.locator("#words-ex-overlay")).toHaveCount(0);
	});
});

// ───────────────────────── Этап Л8b: настройка, исключения, «Turn off here» (DECISIONS п. 248) ─────────────────────────

interface ScoutScript {
	excludeMatches?: string[];
}

/** Регистрация разведчика; нет — `null`. */
async function scoutScript(
	context: BrowserContext,
): Promise<ScoutScript | null> {
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent("serviceworker"));
	return worker.evaluate(async () => {
		const { chrome } = globalThis as unknown as {
			chrome: {
				scripting: {
					getRegisteredContentScripts(f: {
						ids: string[];
					}): Promise<ScoutScript[]>;
				};
			};
		};
		const list = await chrome.scripting.getRegisteredContentScripts({
			ids: ["words-ex-scout"],
		});
		return list[0] ?? null;
	});
}

/** Панель вкладки; `tabId` нет — панель сама активная вкладка. */
async function openPanel(
	context: BrowserContext,
	id: string,
	tabId: number | "" = "",
) {
	const panel = await context.newPage();
	await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
	return panel;
}

async function openSettings(context: BrowserContext, id: string) {
	const panel = await openPanel(context, id);
	await panel.getByRole("tab", { name: "Settings" }).click();
	await expect(panel.getByTestId("auto-find")).toBeEnabled();
	return panel;
}

/**
 * Панель без права на все сайты: в сборке E2E оно выдано, поэтому `chrome.permissions` страницы
 * подменён. `asked` — в каком событии просили право: после `await` жеста уже нет (`none`).
 */
async function withoutRight(context: BrowserContext, answer: boolean) {
	await context.addInitScript((reply) => {
		if (location.protocol !== "chrome-extension:") return;
		const w = window as unknown as {
			asked: string[];
			answer: boolean;
			chrome: {
				permissions: {
					contains(): Promise<boolean>;
					request(): Promise<boolean>;
					onAdded: { addListener(cb: () => void): void };
				};
			};
		};
		w.asked = [];
		w.answer = reply;
		let granted = false;
		const added = new Set<() => void>();
		const api = w.chrome.permissions;
		api.onAdded.addListener = (cb) => void added.add(cb);
		api.contains = async () => granted;
		api.request = async () => {
			w.asked.push(window.event?.type ?? "none");
			granted = w.answer;
			if (granted) for (const cb of added) cb();
			return granted;
		};
	}, answer);
}

const askedOn = (page: Page) =>
	page.evaluate(() => (window as unknown as { asked: string[] }).asked);

test("Л8: исключённый сайт — кнопки нет и в чужом iframe", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await writeLocal(context, {
			...SCOUT_SHORT,
			"words-ex:web-excluded": ["site.test"],
		});
		// Кадр плеера не исключён: разведчик в нём стоит, молчание обеспечивает фон.
		await expect
			.poll(async () => (await scoutScript(context))?.excludeMatches)
			.toContain("*://*.site.test/*");
		const { page, player } = await openSite(context, "/episode/l4");
		await page.waitForTimeout(3000);
		expect(await buttonsIn(page)).toBe(0);
		await expect(player.locator("[id^=words-ex]")).toHaveCount(0);

		// Панель говорит, почему; ручное включение важнее исключения.
		const tabId = await tabIdByUrl(context, "https://site.test/*");
		const panel = await openPanel(context, id, tabId);
		await expect(panel.getByTestId("web-site-excluded")).toHaveText("Excluded");
		await panel.getByTestId("web-site-enable").click();
		await expect(panel.getByTestId("web-site-on")).toBeVisible();
		await expect(panel.getByTestId("web-site-excluded")).toHaveCount(0);
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		expect(await readLocal(context, "words-ex:web-excluded")).toEqual([]);
	});
});

test("Л8: настройка выключена — регистрации разведчика нет", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await writeLocal(context, SCOUT_SHORT);
		const panel = await openSettings(context, id);
		await expect(panel.getByTestId("auto-find")).toBeChecked();
		await panel.getByTestId("auto-find").uncheck();
		await expect.poll(() => scoutScript(context)).toBeNull();
		expect(await readLocal(context, "words-ex:auto-find")).toBe(false);

		const { page } = await openSite(context, "/episode/l4");
		await page.waitForTimeout(3000);
		expect(await buttonsIn(page)).toBe(0);

		await panel.getByTestId("auto-find").check();
		await expect.poll(() => scoutScript(context)).not.toBeNull();
		await page.reload();
		await expectOffer(await playerOnPage(page));
	});
});

test("Л8: Turn off here — после перезагрузки кнопки нет; ручное включение возвращает", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await writeLocal(context, SCOUT_SHORT);
		const { page, player } = await openSite(context, "/episode/l4");
		await expectOffer(player);
		await buttonOf(player).click();
		const tabId = await tabIdByUrl(context, "https://site.test/*");
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");

		const panel = await openPanel(context, id, tabId);
		await panel.getByTestId("web-site-off").click();
		await expect(panel.getByTestId("web-site-excluded")).toHaveText(
			"Excluded · takes effect after the page is reloaded",
		);
		await expect(panel.getByTestId("web-site-enable")).toBeVisible();
		expect(await readLocal(context, "words-ex:web-sites")).toEqual([]);
		expect(await readLocal(context, "words-ex:web-excluded")).toEqual(
			expect.arrayContaining(["zoom.us", "site.test"]),
		);

		await page.reload();
		await playerFrame(page);
		await page.waitForTimeout(3000);
		expect(await buttonsIn(page)).toBe(0);

		await clearStatus(context, tabId);
		await panel.getByTestId("web-site-enable").click();
		await expect(panel.getByTestId("web-site-on")).toBeVisible();
		await waitStatus(context, tabId, (s) => s.subtitles.kind === "track");
		await expect(buttonOf(await playerOnPage(page))).toHaveAttribute(
			"data-mode",
			"hear",
		);
		expect(await readLocal(context, "words-ex:web-excluded")).not.toContain(
			"site.test",
		);
	});
});

test("Л8: список исключений в настройках — добавить, отклонить, убрать", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await openSettings(context, id);
		const items = panel.getByTestId("excluded-item");
		const input = panel.getByTestId("excluded-input");
		const add = panel.getByTestId("excluded-add");
		// Список свёрнут, в заголовке — число; раскрытый остаётся раскрытым.
		const fold = panel.getByTestId("excluded");
		await expect(fold).toHaveText("Excluded sites 6");
		await expect(items.first()).toBeHidden();
		await expect(input).toBeHidden();
		await fold.click();
		await expect(input).toBeVisible();
		await expect(items).toHaveCount(6);

		await input.fill("https://site.test/episode/1?x=2");
		await add.click();
		await expect(items).toHaveCount(7);
		await expect(items.last()).toContainText("site.test");
		await expect(input).toHaveValue("");
		await expect
			.poll(async () => (await scoutScript(context))?.excludeMatches)
			.toContain("*://*.site.test/*");

		// Повтор не добавляется, YouTube и пустое отклоняются с объяснением.
		await input.fill("SITE.test");
		await input.press("Enter");
		await expect(input).toHaveValue("");
		await expect(items).toHaveCount(7);
		for (const bad of ["https://www.youtube.com/watch", "  "]) {
			await input.fill(bad);
			await expect(panel.getByTestId("excluded-error")).toHaveCount(0);
			await add.click();
			await expect(panel.getByTestId("excluded-error")).toBeVisible();
			await expect(items).toHaveCount(7);
		}

		await panel.getByRole("button", { name: "Remove zoom.us" }).click();
		await expect(items).toHaveCount(6);
		expect(await readLocal(context, "words-ex:web-excluded")).toEqual([
			"meet.google.com",
			"teams.microsoft.com",
			"mail.google.com",
			"drive.google.com",
			"photos.google.com",
			"site.test",
		]);
		await expect
			.poll(async () => (await scoutScript(context))?.excludeMatches)
			.not.toContain("*://zoom.us/*");

		await expect(fold).toHaveText("Excluded sites 6");
		await panel.reload();
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(input).toBeVisible();
		await fold.click();
		await panel.reload();
		await panel.getByRole("tab", { name: "Settings" }).click();
		await expect(fold).toBeVisible();
		await expect(input).toBeHidden();
	});
});

test("Л8: права нет — переключатель просит его по жесту; отказ возвращает переключатель", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		// Настройка в хранилище не выключена: тумблер выключен только из-за права.
		await withoutRight(context, false);
		const panel = await openSettings(context, id);
		const toggle = panel.getByTestId("auto-find");
		await expect(toggle).not.toBeChecked();
		await toggle.click();
		await expect(panel.getByTestId("auto-error")).toHaveText(
			"Permission not granted",
		);
		await expect(toggle).not.toBeChecked();
		expect(await askedOn(panel)).toEqual(["change"]);
		expect(await readLocal(context, "words-ex:auto-find")).toBeUndefined();

		await panel.evaluate(() => {
			(window as unknown as { answer: boolean }).answer = true;
		});
		await toggle.click();
		await expect(toggle).toBeChecked();
		await expect(panel.getByTestId("auto-error")).toHaveCount(0);
		await expect
			.poll(() => readLocal(context, "words-ex:auto-find"))
			.toBe(true);
		// Выключение права не просит.
		await toggle.click();
		await expect(toggle).not.toBeChecked();
		expect(await askedOn(panel)).toEqual(["change", "change"]);
	});
});

test("Л8: пустая панель без права предлагает искать плееры; с правом строки нет", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		const panel = await openPanel(context, id);
		await expect(panel.getByTestId("episode-empty")).toBeVisible();
		await panel.waitForTimeout(500);
		await expect(panel.getByTestId("auto-find-ask")).toHaveCount(0);
		await panel.close();

		await withoutRight(context, false);
		const bare = await openPanel(context, id);
		await bare.getByTestId("auto-find-ask").click();
		await expect(bare.getByTestId("auto-find-ask-error")).toBeVisible();
		await bare.evaluate(() => {
			(window as unknown as { answer: boolean }).answer = true;
		});
		await bare.getByTestId("auto-find-ask").click();
		await expect(bare.getByTestId("auto-find-ask")).toHaveCount(0);
		expect(await askedOn(bare)).toEqual(["click", "click"]);
		await bare.close();

		// Настройку выключили сами — не напоминаем.
		await writeLocal(context, { "words-ex:auto-find": false });
		const off = await openPanel(context, id);
		await expect(off.getByTestId("episode-empty")).toBeVisible();
		await off.waitForTimeout(500);
		await expect(off.getByTestId("auto-find-ask")).toHaveCount(0);
	});
});

test("Л8: сайт убрал плеер с кнопкой сбоку (лента X) — страница не зависает", async () => {
	await withExtension(BUILD_DIR, async (context) => {
		await writeLocal(context, SCOUT_SHORT);
		const { page } = await openSite(context, "/episode/late");
		await addPlayer(page, "https://player.test/s/l4-plain");
		const player = await playerOnPage(page);
		await expectOffer(player);
		const alive = await Promise.race([
			player.evaluate(async () => {
				const root = document.querySelector("#words-ex-float")?.parentElement;
				if (!root) return "кнопка не сбоку";
				// Оторванный плеер ещё меняется: сайт доразбирает его разметку.
				root.remove();
				root.append(document.createElement("i"));
				await new Promise((r) => setTimeout(r, 300));
				return "жива";
			}),
			new Promise<string>((r) => setTimeout(() => r("зависла"), 8000)),
		]);
		expect(alive).toBe("жива");
	});
});

// Я2b-2: язык дорожки сайта — по изучаемым (F17). Двойник `l3-de`: английская и немецкая дорожки
// без подписей и `srclang` — язык немецкой узнаётся по тексту.
const L3_DE_KEY = `web:${contentKey(parseSubtitleFile(fixture("web-l3-de.vtt").toString())?.cues ?? [])}`;

test("Я2b-2, Я3: изучаем de и en — сайт сам берёт немецкую дорожку; переводит Chrome", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await storeSettings(context, { "words-ex:learning": ["de", "en"] });
		await openSite(context, "/episode/l3-de");
		const tabId = await enableSite(context, id, "https://site.test/*");
		const status = await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.kind === "track",
		);
		expect(status.subtitles).toMatchObject({
			videoKey: L3_DE_KEY,
			trackKey: `${L3_DE_KEY}:de.human`,
			cues: 5,
		});
		await expect
			.poll(
				async () =>
					(await readDb(context, "tracks", `${L3_DE_KEY}:de.human`))?.lang,
			)
			.toBe("de");
		// Я3: немецкую переводит Chrome парой de→ru.
		const panel = await episodePanel(context, id, tabId);
		await expect(panel.getByTestId("episode-translation")).toHaveText(
			"Chrome: 5 of 5 — done",
		);
	});
});

test("Я2b-2: изучаем только английский — английская; немецкая в списке «не ваш язык»", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		await openSite(context, "/episode/l3-de");
		const tabId = await enableSite(context, id, "https://site.test/*");
		await waitStatus(context, tabId, (s) => s.subtitles.trackKey === L3_TRACK);
		const panel = await episodePanel(context, id, tabId);
		await expect(
			panel.getByTestId("web-track-select").locator("option", {
				hasText: "Das war ein langer Tag.",
			}),
		).toContainText("(not your language)");

		// Добавили немецкий в изучаемые — сайт переключается на немецкую без перезагрузки.
		await storeSettings(context, { "words-ex:learning": ["de", "en"] });
		await waitStatus(
			context,
			tabId,
			(s) => s.subtitles.trackKey === `${L3_DE_KEY}:de.human`,
		);
	});
});
