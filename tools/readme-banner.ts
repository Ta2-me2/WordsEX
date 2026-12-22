/**
 * Шапка README: `node tools/readme-banner.ts` → `.github/assets/banner.webp` (DECISIONS п. 304).
 * Цвета — из иконки с пазлом, реплика — как в оверлее. Углы прозрачные: одна картинка для обеих тем.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const ICON = ".github/assets/icon.png";
const OUT = ".github/assets/banner.webp";
const WIDTH = 1000;
const HEIGHT = 340;

const icon = `data:image/png;base64,${readFileSync(ICON).toString("base64")}`;
const html = `<!doctype html><html><body style="margin:0;background:transparent">
<div style="position:relative;width:${WIDTH}px;height:${HEIGHT}px;box-sizing:border-box;padding:0 56px;border-radius:24px;overflow:hidden;display:flex;align-items:center;gap:36px;background:linear-gradient(115deg,#0a6cf0 0%,#3a45e6 52%,#6d2fd6 100%);color:#fff;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',system-ui,sans-serif">
	<img src="${icon}" width="168" height="168" style="flex:none;filter:drop-shadow(0 10px 24px rgba(10,10,70,.45))">
	<div style="flex:1">
		<div style="font-size:72px;line-height:1;font-weight:700;letter-spacing:-2px">Words EX</div>
		<div style="margin-top:16px;font-size:25px;line-height:1.3;font-weight:500">Watch shows by ear.<br>Peek only when you miss a line.</div>
	</div>
	<div style="flex:none;padding:16px 24px 18px;border-radius:10px;background:rgba(12,12,24,.82);text-align:center">
		<div style="font-size:29px;line-height:1.35;font-weight:500">Das ist mir <span style="padding:1px 6px;border-radius:4px;background:#8d8158">Wurst</span>.</div>
		<div style="margin-top:6px;font-size:21px;color:#ffe08a">I couldn't care less.</div>
	</div>
</div></body></html>`;

const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage({
	viewport: { width: WIDTH, height: HEIGHT },
	deviceScaleFactor: 2,
});
await page.setContent(html, { waitUntil: "load" });
const png = await page.screenshot({ omitBackground: true });
// WebP со скруглёнными прозрачными углами: PNG с градиентом втрое тяжелее.
const webp = await page.evaluate(
	async (src) => {
		const img = new Image();
		img.src = src;
		await img.decode();
		const canvas = document.createElement("canvas");
		canvas.width = img.width;
		canvas.height = img.height;
		canvas.getContext("2d")?.drawImage(img, 0, 0);
		return canvas.toDataURL("image/webp", 0.92);
	},
	`data:image/png;base64,${png.toString("base64")}`,
);
writeFileSync(OUT, Buffer.from(webp.slice(webp.indexOf(",") + 1), "base64"));
await browser.close();
