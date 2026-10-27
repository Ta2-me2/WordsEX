// Словарь EN→RU (этап 13) с нуля: npm run dictionary. `--fresh` — скачать дамп заново.
// Дамп английского Викисловаря от kaikki.org (2,9 ГБ) лежит в ~/.words-ex/cache, в репозиторий
// не попадает. Файл английских статей kaikki помечен устаревшим, поэтому берём сырой дамп
// всех языков и отсеиваем английские статьи сами.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { finished } from "node:stream/promises";
import { constants, createGunzip, gzipSync } from "node:zlib";
import type { DictMeta } from "../../src/core/dictionary.ts";
import { createCollector, type WiktEntry } from "./build.ts";

const URL = "https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz";
const CACHE = join(homedir(), ".words-ex/cache");
const DUMP = join(CACHE, "raw-wiktextract-data.jsonl.gz");
const OUT = "public/dictionary.json.gz";
const META = "public/dictionary.meta.json";

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
const started = Date.now();
const seconds = () => `${Math.round((Date.now() - started) / 1000)} с`;

// Канал до kaikki бывает медленным и рвётся: докачиваем `.part` с места обрыва.
const STALL_MS = 60_000;
const ATTEMPTS = 30;

async function download() {
	if (existsSync(DUMP) && !process.argv.includes("--fresh")) {
		console.info(`Дамп уже скачан: ${DUMP}`);
		return;
	}
	await mkdir(CACHE, { recursive: true });
	const part = `${DUMP}.part`;
	if (process.argv.includes("--fresh")) await rm(part, { force: true });
	console.info(`Качаю ${URL} → ${DUMP}`);
	for (let attempt = 1; ; attempt++) {
		const from = existsSync(part) ? (await stat(part)).size : 0;
		try {
			await fetchFrom(part, from);
			break;
		} catch (error) {
			if (attempt >= ATTEMPTS) throw error;
			console.warn(`  обрыв (${String(error)}), докачиваю с ${mb(from)}`);
		}
	}
	await rename(part, DUMP);
	console.info(`Скачано за ${seconds()}: ${mb((await stat(DUMP)).size)}`);
}

async function fetchFrom(part: string, from: number) {
	const controller = new AbortController();
	const stall = () =>
		setTimeout(
			() => controller.abort(new Error(`нет данных ${STALL_MS / 1000} с`)),
			STALL_MS,
		);
	let timer = stall();
	const out = createWriteStream(part, { flags: from ? "a" : "w" });
	try {
		const res = await fetch(URL, {
			headers: from ? { Range: `bytes=${from}-` } : {},
			signal: controller.signal,
		});
		if (res.status !== (from ? 206 : 200) || !res.body)
			throw new Error(`kaikki ответил ${res.status}`);
		const total = from + Number(res.headers.get("content-length"));
		let got = from;
		let logged = got;
		for await (const chunk of res.body) {
			clearTimeout(timer);
			timer = stall();
			if (!out.write(chunk)) await once(out, "drain");
			got += chunk.length;
			if (got - logged >= 100 * 1024 * 1024) {
				logged = got;
				console.info(`  ${mb(got)} из ${mb(total)}, ${seconds()}`);
			}
		}
		if (got < total) throw new Error(`получено ${mb(got)} из ${mb(total)}`);
	} finally {
		clearTimeout(timer);
		out.end();
		await finished(out);
	}
}

async function collect() {
	const collector = createCollector();
	const lines = createInterface({
		input: createReadStream(DUMP).pipe(createGunzip()),
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	let read = 0;
	let english = 0;
	for await (const line of lines) {
		if (++read % 1_000_000 === 0)
			console.info(`  ${read / 1_000_000} млн строк, ${seconds()}`);
		// Дешёвый отсев до JSON.parse: английских статей — меньше пятой части дампа.
		if (!line.includes('"lang_code": "en"')) continue;
		const entry = JSON.parse(line) as WiktEntry;
		if (entry.lang_code !== "en") continue;
		english++;
		collector.add(entry);
	}
	console.info(`Строк ${read}, английских статей ${english}`);
	return collector.finish();
}

await download();
const bundle = await collect();
const json = JSON.stringify(bundle);
const gz = gzipSync(json, { level: constants.Z_BEST_COMPRESSION });
const meta: DictMeta = {
	version: createHash("sha256").update(gz).digest("hex").slice(0, 12),
	built: new Date().toISOString().slice(0, 10),
	lemmas: Object.keys(bundle.lemmas).length,
	forms: Object.keys(bundle.forms).length,
	bytes: gz.length,
};
await mkdir("public", { recursive: true });
await rm(OUT, { force: true });
await writeFile(OUT, gz);
await writeFile(META, `${JSON.stringify(meta, null, "\t")}\n`);
console.info(
	`Готово за ${seconds()}: ${OUT} — ${mb(gz.length)} сжатый, ${mb(Buffer.byteLength(json))} внутри; ` +
		`лемм ${meta.lemmas}, форм ${meta.forms}, версия ${meta.version}`,
);
