import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type BrowserContext, chromium, type Route } from "@playwright/test";

export const fixture = (name: string) =>
	readFileSync(resolve("tests/fixtures", name));

// Тестовый ролик с Range-ответами: без них Chromium не умеет перематывать видео.
export function serveVideo(route: Route) {
	const video = fixture("test-video.webm");
	const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? "");
	const start = range ? Number(range[1]) : 0;
	const end = range?.[2] ? Number(range[2]) : video.length - 1;
	return route.fulfill({
		status: range ? 206 : 200,
		contentType: "video/webm",
		headers: {
			"accept-ranges": "bytes",
			"content-range": `bytes ${start}-${end}/${video.length}`,
		},
		body: video.subarray(start, end + 1),
	});
}

// Встроенный Chromium: Chrome stable с версии 137 не загружает расширения флагом.
export async function withExtension(
	dir: string,
	run: (context: BrowserContext, id: string) => Promise<void>,
) {
	const context = await chromium.launchPersistentContext("", {
		channel: "chromium",
		args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
	});
	try {
		const worker =
			context.serviceWorkers()[0] ??
			(await context.waitForEvent("serviceworker"));
		await run(context, new URL(worker.url()).host);
	} finally {
		await context.close();
	}
}
