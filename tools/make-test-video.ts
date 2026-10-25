// Тестовый ролик для E2E: 20 с, 320×180, полоса прогресса и мигающий квадрат. Нужен только seekable WebM.
// Запуск: node tools/make-test-video.ts. ffmpeg берём из кэша Playwright: он умеет только JPEG-кадры
// из stdin → VP9, поэтому кадры рисует canvas в Chromium Playwright.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const W = 320;
const H = 180;
const FPS = 25;
const SECONDS = 20;
const OUT = "tests/fixtures/test-video.webm";

const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).find((name) => name.startsWith("ffmpeg-"));
if (!dir)
	throw new Error("ffmpeg Playwright не найден: npx playwright install");

const ffmpeg = spawn(
	join(cache, dir, "ffmpeg-mac"),
	[
		...["-y", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(FPS)],
		...["-i", "pipe:0", "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p"],
		// Ключевой кадр каждые 0,5 с: перемотка попадает точно.
		...["-g", String(FPS / 2), "-b:v", "120k", "-an", OUT],
	],
	{ stdio: ["pipe", "inherit", "inherit"] },
);
const done = new Promise((resolve) => ffmpeg.on("close", resolve));

const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage();
const frames = FPS * SECONDS;
for (let f = 0; f < frames; f++) {
	const jpeg: string = await page.evaluate(
		([f, frames, W, H]) => {
			const canvas = document.createElement("canvas");
			canvas.width = W;
			canvas.height = H;
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("нет canvas");
			ctx.fillStyle = "#181818";
			ctx.fillRect(0, 0, W, H);
			ctx.fillStyle = "#ddd";
			ctx.fillRect(0, H - 30, (W * f) / frames, 20);
			if (f % 10 < 5) ctx.fillRect(10, 10, 30, 30);
			ctx.font = "32px sans-serif";
			ctx.fillText(`${(f / 25).toFixed(1)} s`, 100, 90);
			return canvas.toDataURL("image/jpeg", 0.8).split(",")[1] ?? "";
		},
		[f, frames, W, H] as const,
	);
	ffmpeg.stdin.write(Buffer.from(jpeg, "base64"));
}
ffmpeg.stdin.end();
await done;
await browser.close();
