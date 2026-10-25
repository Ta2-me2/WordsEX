import { type BrowserContext, chromium } from "@playwright/test";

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
