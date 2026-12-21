/**
 * `npm run store:images` — картинки карточки Chrome Web Store (этап 31, DECISIONS п. 302).
 *
 * - `store/images/promo-440x280.png` — малая промо-плитка, всегда.
 * - `store/images/screenshot-N.png` (1280×800) — из снимков экрана `store/raw/N.png` (N = 1…5):
 *   снимок вписывается под подпись из `CAPTIONS`. Снимки снимает пользователь в Dia на живом
 *   видео: Chromium из Playwright на живом YouTube субтитров не получает (п. 07.12.2026).
 *
 * Рисует headless Chromium из Playwright: HTML → PNG, без сторонних библиотек картинок.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const OUT = "store/images";
const RAW = "store/raw";

/** Подписи скриншотов по номеру снимка — английские, как карточка по умолчанию. */
export const CAPTIONS: Record<number, string> = {
	1: "Watch by ear. Peek at a line only when you miss it",
	2: "Click a word: dictionary and its meaning in this line",
	3: "The whole episode, your words and the translator in the side panel",
	4: "Practice: turn a YouTube video into a dictation",
	5: "Words go to the Words app with the actor’s voice",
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

function screenshotHtml(shot: string, caption: string) {
	return `<!doctype html><html><body style="margin:0">
<div style="width:1280px;height:800px;box-sizing:border-box;padding:40px 56px 48px;background:#f2f2f7;font-family:${FONT};display:flex;flex-direction:column;align-items:center;gap:28px">
	<div style="font-size:34px;font-weight:600;letter-spacing:-0.3px;color:#1d1d1f;text-align:center">${caption}</div>
	<div style="flex:1;min-height:0;width:100%;display:flex;justify-content:center;align-items:center">
		<img src="${shot}" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.18)">
	</div>
</div></body></html>`;
}

if (import.meta.main) {
	mkdirSync(OUT, { recursive: true });
	const browser = await chromium.launch({ channel: "chromium" });
	const page = await browser.newPage({ deviceScaleFactor: 1 });
	const render = async (
		html: string,
		width: number,
		height: number,
		path: string,
	) => {
		await page.setViewportSize({ width, height });
		await page.setContent(html, { waitUntil: "load" });
		await page.screenshot({ path, clip: { x: 0, y: 0, width, height } });
		console.log(`${path}: ${width}×${height}`);
	};
	await render(
		promoHtml(dataUrl("public/icon/128.png")),
		440,
		280,
		`${OUT}/promo-440x280.png`,
	);
	for (const [n, caption] of Object.entries(CAPTIONS)) {
		const raw = `${RAW}/${n}.png`;
		if (!existsSync(raw)) continue;
		await render(
			screenshotHtml(dataUrl(raw), caption),
			1280,
			800,
			`${OUT}/screenshot-${n}.png`,
		);
	}
	await browser.close();
}
