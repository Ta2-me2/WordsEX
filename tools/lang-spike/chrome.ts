// Спайк Я0: Chrome Translator и LanguageDetector в Chrome stable. node tools/lang-spike/chrome.ts [--download]
// Playwright `channel: "chrome"`, свой профиль в ~/.words-ex/cache/lang-spike/chrome-profile (не профиль
// пользователя и не .chrome-profile), страница на localhost с iframe с 127.0.0.1 — чужой источник.
// Изолированный мир — как у контент-скрипта: CDP `Page.createIsolatedWorld`.
// `--download` качает пакеты de→ru, fr→en, es→de и модель детектора по клику и меряет рост профиля.
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Frame } from "@playwright/test";
import {
	allPairs,
	chromeCode,
	type PairResult,
	summarizeMatrix,
	WORDS_LANGS,
} from "./chrome-summary.ts";

const ROOT = join(homedir(), ".words-ex/cache/lang-spike");
const PROFILE = join(ROOT, "chrome-profile");
const DOWNLOAD = process.argv.includes("--download");

// Свои фразы, не чужие субтитры: для времени перевода и вида результата.
const SAMPLES: Record<string, string[]> = {
	de: [
		"Wo hast du den Schlüssel hingelegt?",
		"Ich habe keine Ahnung, wovon du redest.",
		"Lass uns morgen früh weitermachen.",
		"Das ist doch nicht dein Ernst!",
		"Er ist gestern nicht nach Hause gekommen.",
	],
	fr: [
		"Je ne sais pas ce qu'il veut dire.",
		"On se retrouve devant la gare à huit heures.",
		"Tu aurais dû me le dire plus tôt.",
	],
	es: [
		"No me digas que lo has olvidado otra vez.",
		"Vamos a llegar tarde si no te das prisa.",
		"¿Quién te ha dicho eso?",
	],
};

const page = (body: string) => `<!doctype html><meta charset="utf-8">${body}`;
const server = createServer((req, res) => {
	res.setHeader("content-type", "text/html; charset=utf-8");
	if (req.url === "/frame") return res.end(page("<p>iframe</p>"));
	const port = (server.address() as AddressInfo).port;
	res.end(
		page(
			`<button id="go">go</button><iframe src="http://127.0.0.1:${port}/frame"></iframe>`,
		),
	);
});
await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
const port = (server.address() as AddressInfo).port;

const du = () =>
	Number(execFileSync("du", ["-sk", PROFILE]).toString().split("\t")[0]) * 1024;
const dirs = () =>
	execFileSync("find", [PROFILE, "-maxdepth", "2", "-type", "d"])
		.toString()
		.split("\n")
		.filter(Boolean);

await mkdir(PROFILE, { recursive: true });
const context = await chromium.launchPersistentContext(PROFILE, {
	channel: "chrome",
	headless: false,
	// Пакеты переводчика и модель детектора — компоненты Chrome: без этих флагов детектор «unavailable».
	ignoreDefaultArgs: [
		"--disable-component-update",
		"--disable-background-networking",
		"--disable-field-trial-config",
	],
});
const tab = context.pages()[0] ?? (await context.newPage());
await tab.goto(`http://localhost:${port}/`);
await tab.waitForTimeout(1500);

const presence = (frame: Frame) =>
	frame.evaluate(async () => {
		const g = globalThis as unknown as {
			Translator?: { availability(o: object): Promise<string> };
			LanguageDetector?: { availability(o?: object): Promise<string> };
		};
		const safe = async (f: () => Promise<string> | undefined) => {
			try {
				return (await f()) ?? "нет глобала";
			} catch (error) {
				return `ошибка: ${(error as Error).name}`;
			}
		};
		return {
			translator: typeof g.Translator,
			detector: typeof g.LanguageDetector,
			deRu: await safe(() =>
				g.Translator?.availability({
					sourceLanguage: "de",
					targetLanguage: "ru",
				}),
			),
			detect: await safe(() => g.LanguageDetector?.availability()),
		};
	});

const report: Record<string, unknown> = {
	chrome:
		context.browser()?.version() ??
		(await tab.evaluate(() => navigator.userAgent)),
	main: await presence(tab.mainFrame()),
	iframe: await presence(tab.frames()[1] as Frame),
};

// Изолированный мир главного кадра: там живёт контент-скрипт.
const cdp = await context.newCDPSession(tab);
const tree = (await cdp.send("Page.getFrameTree")) as {
	frameTree: { frame: { id: string } };
};
const world = (await cdp.send("Page.createIsolatedWorld", {
	frameId: tree.frameTree.frame.id,
	worldName: "words-ex-spike",
})) as { executionContextId: number };
const isolated = (await cdp.send("Runtime.evaluate", {
	contextId: world.executionContextId,
	awaitPromise: true,
	returnByValue: true,
	expression: `(async () => ({ translator: typeof Translator, detector: typeof LanguageDetector,
		deRu: typeof Translator === "function" ? await Translator.availability({ sourceLanguage: "de", targetLanguage: "ru" }) : null,
		detect: typeof LanguageDetector === "function" ? await LanguageDetector.availability() : null }))()`,
})) as { result: { value: unknown } };
report.isolated = isolated.result.value;

// Матрица 31 × 31.
const pairs = allPairs().map(([source, target]) => ({
	source,
	target,
	chrome: [chromeCode(source), chromeCode(target)],
}));
const results: PairResult[] = await tab.evaluate(async (pairs) => {
	const T = (
		globalThis as unknown as {
			Translator: { availability(o: object): Promise<string> };
		}
	).Translator;
	const out = [];
	for (const p of pairs) {
		let availability: string;
		try {
			availability = await T.availability({
				sourceLanguage: p.chrome[0],
				targetLanguage: p.chrome[1],
			});
		} catch (error) {
			availability = `error:${(error as Error).name}`;
		}
		out.push({ source: p.source, target: p.target, availability });
	}
	return out;
}, pairs);
report.matrix = summarizeMatrix(results);
report.detectorLangs = await tab.evaluate(async (langs) => {
	const D = (
		globalThis as unknown as {
			LanguageDetector: { availability(o: object): Promise<string> };
		}
	).LanguageDetector;
	const out: Record<string, string> = {};
	for (const l of langs)
		out[l] = await D.availability({ expectedInputLanguages: [l] }).catch(
			(e: Error) => `error:${e.name}`,
		);
	return out;
}, WORDS_LANGS.map(chromeCode));

if (DOWNLOAD) {
	const steps: unknown[] = [];
	const before = dirs();
	for (const [source, target] of [
		["de", "ru"],
		["fr", "en"],
		["es", "de"],
	] as const) {
		const size = du();
		const started = Date.now();
		// Клик — жест пользователя: без него `create` не качает.
		await tab.evaluate(
			([source, target]) => {
				const w = window as unknown as { pending?: Promise<unknown> };
				document.querySelector("#go")?.addEventListener(
					"click",
					() => {
						w.pending = (
							globalThis as unknown as {
								Translator: { create(o: object): Promise<unknown> };
							}
						).Translator.create({
							sourceLanguage: source,
							targetLanguage: target,
						});
					},
					{ once: true },
				);
			},
			[source, target],
		);
		await tab.click("#go");
		const translated = await tab.evaluate(
			async ([lines]) => {
				const w = window as unknown as {
					pending: Promise<{ translate(s: string): Promise<string> }>;
				};
				const t = await w.pending;
				const out: string[] = [];
				const at = performance.now();
				for (const line of lines) out.push(await t.translate(line));
				return { out, ms: Math.round(performance.now() - at) };
			},
			[SAMPLES[source] ?? []] as const,
		);
		const availability = await tab.evaluate(
			async ([s, t]) =>
				(
					globalThis as unknown as {
						Translator: { availability(o: object): Promise<string> };
					}
				).Translator.availability({ sourceLanguage: s, targetLanguage: t }),
			[source, target],
		);
		steps.push({
			pair: `${source}>${target}`,
			bytes: du() - size,
			createMs: Date.now() - started - translated.ms,
			translateMs: translated.ms,
			lines: translated.out.length,
			availability,
			translated: translated.out,
		});
	}
	// После скачивания: что ещё стало «available» (идёт ли de→ru через английский).
	report.afterDownload = await tab.evaluate(async () => {
		const T = (
			globalThis as unknown as {
				Translator: { availability(o: object): Promise<string> };
			}
		).Translator;
		const out: Record<string, string> = {};
		for (const [s, t] of [
			["de", "en"],
			["en", "de"],
			["en", "ru"],
			["ru", "de"],
			["fr", "de"],
			["es", "en"],
			["it", "ru"],
		])
			out[`${s}>${t}`] = await T.availability({
				sourceLanguage: s,
				targetLanguage: t,
			});
		return out;
	});
	report.downloads = steps;
	report.newDirs = dirs().filter((d) => !before.includes(d));
}

await writeFile(
	join(ROOT, `chrome${DOWNLOAD ? "-download" : ""}.json`),
	JSON.stringify({ report, results }, null, "\t"),
);
console.info(JSON.stringify(report, null, 2));
await context.close();
server.close();
