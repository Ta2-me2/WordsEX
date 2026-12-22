/**
 * `npm run store:images` — картинки карточки Chrome Web Store (этап 31, DECISIONS п. 302).
 *
 * - `store/images/promo-440x280.png` — малая промо-плитка, всегда.
 * - `store/images/screenshot-N.png` (1280×800) — из снимков экрана `store/raw/N.png` (N = 1…5):
 *   снимок обрезается, размывается и вписывается под подпись по `SHOTS`. Снимки снимает пользователь в Dia на живом
 *   видео: Chromium из Playwright на живом YouTube субтитров не получает (п. 07.12.2026).
 *
 * Рисует headless Chromium из Playwright: HTML → PNG, без сторонних библиотек картинок.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const OUT = "store/images";
const RAW = "store/raw";

/** Доли картинки: x, y, ширина, высота от 0 до 1. */
export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Окно Dia без его сайдбара (там личные вкладки) и без тени окна — снимки 3644×2264. */
const BROWSER: Rect = { x: 0.1357, y: 0.0368, w: 0.83, h: 0.894 };

/**
 * Скриншоты карточки по номеру снимка: подпись (английская, как карточка по умолчанию), обрезка
 * снимка и размытые области (доли уже обрезанного). Под снимки пользователя от 21.12.2026.
 */
export const SHOTS: Record<
	number,
	{ caption: string; crop?: Rect; blur?: Rect[] }
> = {
	1: {
		caption: "Watch by ear. Peek at a line only when you miss it",
		crop: BROWSER,
	},
	2: {
		caption: "Click a word: dictionary and its meaning in this line",
		crop: BROWSER,
	},
	3: {
		caption: "The whole episode, its translation and export in the side panel",
		crop: BROWSER,
	},
	4: {
		caption: "Practice: turn a YouTube video into a dictation",
		crop: BROWSER,
		// Чужой клип — размыт, как кнопкой «Blur video» в самой Practice.
		blur: [{ x: 0, y: 0.044, w: 1, h: 0.52 }],
	},
	5: {
		caption: "Words go to the Words app with the line from the video",
		// Только карточка слова: в списке за ней — чужие словечки.
		crop: { x: 0.3375, y: 0.143, w: 0.326, h: 0.67 },
	},
};

const dataUrl = (path: string) =>
	`data:image/png;base64,${readFileSync(path).toString("base64")}`;

const FONT = `-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', system-ui, sans-serif`;

function promoHtml(icon: string) {
	return `<!doctype html><html><body style="margin:0">
<div style="width:440px;height:280px;box-sizing:border-box;padding:36px 36px 0;background:#1c1c1e;color:#fff;font-family:${FONT};overflow:hidden">
	<div style="display:flex;align-items:center;gap:14px">
		<img src="${icon}" width="56" height="56" style="border-radius:13px">
		<div style="font-size:34px;font-weight:700;letter-spacing:-0.5px">Words EX</div>
	</div>
	<div style="margin-top:14px;font-size:17px;line-height:1.35;color:rgba(255,255,255,.72)">Watch by ear. Peek when you need it.<br>Keep the words.</div>
	<div style="margin-top:26px;display:inline-block;padding:6px 14px;border-radius:6px;background:rgba(0,0,0,.6);box-shadow:0 0 0 1px rgba(255,255,255,.12);font-size:24px;font-weight:500">
		Tyler <span style="color:#30d158">ran</span> away.
	</div>
</div></body></html>`;
}

function screenshotHtml(
	shot: string,
	caption: string,
	crop: Rect = { x: 0, y: 0, w: 1, h: 1 },
	blur: Rect[] = [],
) {
	return `<!doctype html><html><body style="margin:0">
<div style="width:1280px;height:800px;box-sizing:border-box;padding:40px 56px 48px;background:#f2f2f7;font-family:${FONT};display:flex;flex-direction:column;align-items:center;gap:28px">
	<div style="font-size:34px;font-weight:600;letter-spacing:-0.3px;color:#1d1d1f;text-align:center">${caption}</div>
	<div id="box" style="flex:1;min-height:0;width:100%;display:flex;justify-content:center;align-items:center">
		<canvas id="c" style="max-width:100%;max-height:100%;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.18)"></canvas>
	</div>
</div>
<script>{
	const crop = ${JSON.stringify(crop)}, blur = ${JSON.stringify(blur)};
	const img = new Image();
	img.onload = () => {
		const sx = img.width * crop.x, sy = img.height * crop.y;
		const w = Math.round(img.width * crop.w), h = Math.round(img.height * crop.h);
		const c = document.getElementById("c");
		c.width = w; c.height = h;
		const ctx = c.getContext("2d");
		ctx.drawImage(img, sx, sy, w, h, 0, 0, w, h);
		for (const r of blur) {
			const rx = r.x * w, ry = r.y * h, rw = r.w * w, rh = r.h * h;
			ctx.save();
			ctx.beginPath(); ctx.rect(rx, ry, rw, rh); ctx.clip();
			ctx.filter = "blur(48px)";
			ctx.drawImage(c, rx, ry, rw, rh, rx, ry, rw, rh);
			ctx.restore();
		}
		document.body.dataset.ready = "1";
	};
	img.onerror = () => { document.body.dataset.ready = "error"; };
	img.src = "${shot}";
}</script></body></html>`;
}

if (import.meta.main) {
	mkdirSync(OUT, { recursive: true });
	const browser = await chromium.launch({ channel: "chromium" });
	const page = await browser.newPage({ deviceScaleFactor: 1 });
	page.on("pageerror", (e) => console.error("страница:", e.message));
	const render = async (
		html: string,
		width: number,
		height: number,
		path: string,
	) => {
		await page.setViewportSize({ width, height });
		await page.setContent(html, { waitUntil: "load" });
		if (html.includes('id="c"'))
			await page.waitForSelector("body[data-ready]", { state: "attached" });
		await page.screenshot({ path, clip: { x: 0, y: 0, width, height } });
		console.log(`${path}: ${width}×${height}`);
	};
	await render(
		promoHtml(dataUrl("public/icon/128.png")),
		440,
		280,
		`${OUT}/promo-440x280.png`,
	);
	for (const [n, { caption, crop, blur }] of Object.entries(SHOTS)) {
		const raw = `${RAW}/${n}.png`;
		if (!existsSync(raw)) continue;
		await render(
			screenshotHtml(dataUrl(raw), caption, crop, blur),
			1280,
			800,
			`${OUT}/screenshot-${n}.png`,
		);
	}
	await browser.close();
}
