/**
 * Живая шапка README: `node tools/readme-banner.ts` → `.github/assets/banner.webp` (DECISIONS п. 304).
 * Фраза в карточке меняет язык, перевод — нет. Углы прозрачные: одна картинка для обеих тем.
 * Первый кадр — вся шапка, дальше — только карточка: так файл легче.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const ASSETS = ".github/assets";
const OUT = `${ASSETS}/banner.webp`;
const WIDTH = 1000;
const HEIGHT = 400;
const SCALE = 2;
const HOLD_MS = 1900;
const FADE_MS = 50;
const FADE = [0.2, 0.4, 0.6, 0.8];

const data = (file: string) =>
	`data:image/${file.endsWith(".svg") ? "svg+xml" : "png"};base64,${readFileSync(`${ASSETS}/${file}`).toString("base64")}`;

const mark = (word: string) =>
	`<span style="padding:1px 6px;border-radius:4px;background:#8d8158">${word}</span>`;

const PHRASES = [
	["de", "German", `Das ist mir ${mark("Wurst")}.`],
	["es", "Spanish", `Me importa un ${mark("pepino")}.`],
	["ja", "Japanese", `${mark("どうでも")}いい。`],
	["fr", "French", `Je m’en ${mark("fiche")}.`],
	["pt", "Portuguese", `Não estou ${mark("nem aí")}.`],
] as const;

const white = (name: string) =>
	`<img src="${data(`logos/${name}.svg`)}" height="24">`;
const tile = "width:28px;height:28px;border-radius:7px";
const SITES = [
	[white("youtube"), "YouTube"],
	[white("netflix"), "Netflix"],
	[white("vimeo"), "Vimeo"],
	[
		// В файле под лицом подпись с доменом: показываем только лицо.
		`<span style="${tile};background:#fff url(${data("logos/kinogo.png")}) 50% 14%/39px 39px no-repeat"></span>`,
		"KinoGo",
	],
	[`<img src="${data("logos/myflixerz.png")}" style="${tile}">`, "MyFlixerZ"],
]
	.map(
		([logo, name]) =>
			`<span style="display:flex;align-items:center;gap:9px">${logo}${name}</span>`,
	)
	.join("");

const banner = ([lang, name, phrase]: (typeof PHRASES)[number]) =>
	`<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:transparent">
<div style="width:${WIDTH}px;height:${HEIGHT}px;border-radius:24px;overflow:hidden;display:flex;flex-direction:column;background:linear-gradient(115deg,#0a6cf0 0%,#3a45e6 52%,#6d2fd6 100%);color:#fff;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',system-ui,sans-serif">
	<div style="flex:1;display:flex;align-items:center;gap:32px;padding:0 48px">
		<img src="${data("icon.png")}" width="156" height="156" style="flex:none;filter:drop-shadow(0 10px 24px rgba(10,10,70,.45))">
		<div style="flex:1">
			<div style="font-size:68px;line-height:1;font-weight:700;letter-spacing:-2px;white-space:nowrap">Words EX</div>
			<div style="margin-top:16px;font-size:24px;line-height:1.35;font-weight:500">Learn any of 31 languages<br>from shows you already watch.</div>
		</div>
		<div id="card" style="flex:none;width:330px;height:128px;box-sizing:border-box;padding-top:14px;border-radius:12px;background:rgba(12,12,24,.82);text-align:center">
			<div style="font-size:15px;line-height:20px;font-weight:600;opacity:.65">${name}</div>
			<div lang="${lang}" style="margin-top:3px;height:42px;font-size:28px;line-height:42px;font-weight:500;white-space:nowrap">${phrase}</div>
			<div style="margin-top:4px;font-size:21px;line-height:26px;color:#ffe08a">I couldn't care less.</div>
		</div>
	</div>
	<div style="height:72px;padding:0 48px;display:flex;align-items:center;justify-content:space-between;background:rgba(10,10,50,.28);font-size:20px;font-weight:600">
		${SITES}<span style="opacity:.85;font-weight:500">+ other sites with subtitles</span>
	</div>
</div></body></html>`;

const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage({
	viewport: { width: WIDTH, height: HEIGHT },
	deviceScaleFactor: SCALE,
});
const shots: string[] = [];
let card = { x: 0, y: 0, width: 0, height: 0 };
for (const phrase of PHRASES) {
	await page.setContent(banner(phrase), { waitUntil: "load" });
	card = (await page.locator("#card").boundingBox()) ?? card;
	const png = await page.screenshot({ omitBackground: true });
	shots.push(`data:image/png;base64,${png.toString("base64")}`);
}

// Смещение кадра в WebP — в парах пикселей.
const even = (n: number) => Math.round((n * SCALE) / 2) * 2;
const area = {
	x: even(card.x),
	y: even(card.y),
	w: even(card.width),
	h: even(card.height),
};
const full = { x: 0, y: 0, w: WIDTH * SCALE, h: HEIGHT * SCALE };

const steps = PHRASES.flatMap((_, i) => [
	{ from: i, to: i, alpha: 0, ms: HOLD_MS, box: i ? area : full },
	...FADE.map((alpha) => ({
		from: i,
		to: (i + 1) % PHRASES.length,
		alpha,
		ms: FADE_MS,
		box: area,
	})),
]);

const images = await page.evaluate(
	async ({ shots, steps }) => {
		const loaded = await Promise.all(
			shots.map(async (src) => {
				const img = new Image();
				img.src = src;
				await img.decode();
				return img;
			}),
		);
		return steps.map(({ from, to, alpha, box }) => {
			const canvas = document.createElement("canvas");
			canvas.width = box.w;
			canvas.height = box.h;
			const ctx = canvas.getContext("2d");
			const [now, next] = [loaded[from], loaded[to]];
			if (!ctx || !now || !next) throw new Error("Кадр не нарисован");
			ctx.drawImage(now, -box.x, -box.y);
			if (alpha) {
				ctx.globalAlpha = alpha;
				ctx.drawImage(next, -box.x, -box.y);
			}
			return canvas.toDataURL("image/webp", 0.92);
		});
	},
	{ shots, steps },
);
await browser.close();

// Анимированный WebP: https://developers.google.com/speed/webp/docs/riff_container
const u24 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255, n >> 16]);
const chunk = (type: string, body: Buffer) => {
	const size = Buffer.alloc(4);
	size.writeUInt32LE(body.length);
	return Buffer.concat([
		Buffer.from(type),
		size,
		body,
		Buffer.alloc(body.length % 2),
	]);
};

/** Куски самой картинки из файла, который отдал canvas: без RIFF и VP8X. */
function pixels(url: string): Buffer {
	const file = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
	const parts: Buffer[] = [];
	for (let at = 12; at < file.length; ) {
		const type = file.toString("latin1", at, at + 4);
		const size = file.readUInt32LE(at + 4);
		const end = at + 8 + size + (size % 2);
		if (["ALPH", "VP8 ", "VP8L"].includes(type))
			parts.push(file.subarray(at, end));
		at = end;
	}
	return Buffer.concat(parts);
}

const NO_BLEND = 2;
const frames = steps.map(({ box, ms }, i) =>
	chunk(
		"ANMF",
		Buffer.concat([
			u24(box.x / 2),
			u24(box.y / 2),
			u24(box.w - 1),
			u24(box.h - 1),
			u24(ms),
			Buffer.from([NO_BLEND]),
			pixels(images[i] ?? ""),
		]),
	),
);
const ALPHA_AND_ANIMATION = 0x12;
const body = Buffer.concat([
	Buffer.from("WEBP"),
	chunk(
		"VP8X",
		Buffer.concat([
			Buffer.from([ALPHA_AND_ANIMATION, 0, 0, 0]),
			u24(full.w - 1),
			u24(full.h - 1),
		]),
	),
	chunk("ANIM", Buffer.alloc(6)),
	...frames,
]);
writeFileSync(OUT, chunk("RIFF", body));
