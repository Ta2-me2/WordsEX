import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { readPacks, spyDownloads, withExtension } from "./helpers";

const BUILD_DIR = resolve(".output/chrome-mv3");

interface Run {
	gesture: string;
	ok: boolean;
	seconds?: number;
	peak?: number;
	sampleRate?: number;
	aacSupported?: boolean;
	codec?: string;
	clip?: string;
}

test("спайк звука: тон через offscreen — клип 4 с, пакет с аудио", async () => {
	await withExtension(
		BUILD_DIR,
		async (context, id) => {
			const panel = await context.newPage();
			await panel.goto(`chrome-extension://${id}/sidepanel.html`);
			await panel.getByRole("tab", { name: "Звук" }).click();
			await panel.getByTestId("spike-tone").click();

			const first = async (): Promise<Run | undefined> =>
				panel.evaluate(async () => {
					const { chrome } = globalThis as unknown as {
						chrome: {
							storage: {
								session: { get(k: string): Promise<Record<string, unknown>> };
							};
						};
					};
					const got = await chrome.storage.session.get("words-ex:audio-spike");
					return (got["words-ex:audio-spike"] as Run[] | undefined)?.[0];
				});
			await expect
				.poll(async () => (await first())?.gesture, { timeout: 15_000 })
				.toBe("test");
			const run = await first();
			expect(run?.ok).toBe(true);
			expect(run?.seconds).toBeGreaterThan(3.95);
			expect(run?.seconds).toBeLessThan(4.05);
			expect(run?.peak).toBeGreaterThan(0.45);
			expect(run?.peak).toBeLessThan(0.55);
			expect(run?.sampleRate).toBeGreaterThan(0);
			expect(run?.codec).toBe(run?.aacSupported ? "m4a" : "wav");
			const clip = Buffer.from(run?.clip ?? "", "base64");
			if (run?.codec === "wav") {
				expect(clip.toString("latin1", 0, 4)).toBe("RIFF");
				expect(clip.toString("latin1", 8, 12)).toBe("WAVE");
			} else expect(clip.toString("latin1", 4, 8)).toBe("ftyp");

			await expect(panel.getByTestId("spike-run").first()).toContainText(
				"звук есть",
			);

			await spyDownloads(panel);
			await panel.getByTestId("spike-pack").first().click();
			await expect.poll(async () => (await readPacks(panel)).length).toBe(1);
			const [pack] = await readPacks(panel);
			const entries = pack?.manifest.entries ?? [];
			expect(entries).toHaveLength(1);
			expect(entries[0]?.kind).toBe("phrase");
			const file =
				(entries[0]?.audio as { file: string } | undefined)?.file ?? "";
			expect(file).toMatch(/^Media\//);
			expect(pack?.files[file]?.length).toBe(clip.length);
		},
		"",
		["--autoplay-policy=no-user-gesture-required"],
	);
});
