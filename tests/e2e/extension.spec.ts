import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { EXTENSION_ID } from "../../tools/extension-id";
import { withExtension } from "./helpers";

const BUILD_DIR = resolve(".output/chrome-mv3");

test("боковая панель открывается без ошибок", async () => {
	await withExtension(BUILD_DIR, async (context, id) => {
		expect(id).toBe(EXTENSION_ID);

		const page = await context.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text());
		});

		await page.goto(`chrome-extension://${id}/sidepanel.html`);
		await expect(page.getByRole("heading", { name: "Words EX" })).toBeVisible();
		expect(errors).toEqual([]);
	});
});

test("ID не зависит от папки, из которой загружено расширение", async () => {
	const dir = await mkdtemp(join(tmpdir(), "words-ex-"));
	try {
		await cp(BUILD_DIR, dir, { recursive: true });
		await withExtension(dir, async (_context, id) => {
			expect(id).toBe(EXTENSION_ID);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
