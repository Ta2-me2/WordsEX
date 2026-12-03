// Спайк Я0: что YouTube знает о языке звука ролика. node tools/lang-spike/youtube.ts <id>…
// Chromium Playwright без входа и без расширения: player response и озвучки плеера. Сырьё — в
// ~/.words-ex/cache/lang-spike/youtube/<id>/. Субтитры так не снять: автоматическому браузеру
// timedtext отвечает пусто, а get_transcript — 400 (Я0a); их снимаем в Dia.
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { summarizeYoutube, type YtResponse } from "./youtube-summary.ts";

const OUT = join(homedir(), ".words-ex/cache/lang-spike/youtube");

const ids = process.argv.slice(2);
if (!ids.length) throw new Error("нужны id роликов");

const browser = await chromium.launch({ channel: "chromium" });
const context = await browser.newContext({ locale: "en-US" });
await context.addCookies([
	{ name: "SOCS", value: "CAI", domain: ".youtube.com", path: "/" },
]);

for (const id of ids) {
	const page = await context.newPage();
	await page.goto(`https://www.youtube.com/watch?v=${id}`);
	await page.waitForFunction(
		(id) =>
			(
				document.querySelector("#movie_player") as unknown as {
					getPlayerResponse?: () => YtResponse;
				} | null
			)?.getPlayerResponse?.()?.videoDetails?.videoId === id,
		id,
		{ timeout: 30_000 },
	);
	const { response, player } = await page.evaluate(() => {
		const p = document.querySelector("#movie_player") as unknown as Record<
			string,
			(...args: unknown[]) => unknown
		>;
		const call = (name: string) => {
			try {
				return p[name]?.();
			} catch (error) {
				return `throws: ${String(error)}`;
			}
		};
		// Объекты озвучек плеера внутренние (имена полей минифицированы): берём простые поля.
		const plain = (value: unknown) =>
			JSON.parse(
				JSON.stringify(value, (key, v) =>
					typeof v === "function" || key === "captionTracks" ? undefined : v,
				) ?? "null",
			);
		return {
			response: call("getPlayerResponse"),
			player: {
				audioTrack: plain(call("getAudioTrack")),
				availableAudioTracks: plain(call("getAvailableAudioTracks")),
			},
		};
	});
	const pr = response as YtResponse;
	const summary = summarizeYoutube(pr);
	const dir = join(OUT, id);
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "response.json"), JSON.stringify(pr));
	await writeFile(
		join(dir, "summary.json"),
		JSON.stringify({ summary, player }, null, "\t"),
	);
	const audio = summary.audio
		.map(
			(a) =>
				`${a.id}${a.isDefault ? "*" : ""}${a.namedOriginal ? "(orig)" : ""}`,
		)
		.join(" ");
	console.info(
		[
			id,
			pr.videoDetails?.title?.slice(0, 40),
			`люди [${summary.human.join(" ")}]`,
			`asr [${summary.asr.join(" ")}]`,
			`звук ${summary.speech ?? "?"} (${summary.speechBy ?? "—"})`,
			`озвучки: ${audio || "—"}`,
			`плеер: ${JSON.stringify(player.audioTrack).slice(0, 140)}`,
		].join("\t"),
	);
	await page.close();
}
await browser.close();
