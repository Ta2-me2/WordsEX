// Словари с нуля: npm run dictionary. Английский EN→RU (этап 13) — `public/dictionary.json.gz`,
// 27 языков с пробелами (Я5), японский, китайский и тайский (Я9b) — `public/dictionaries/<язык>.json.gz`,
// всё за один проход дампа.
// `--fresh` — скачать дамп заново; `--only de,fr` — только эти языки (английский не пишется).
// Дамп английского Викисловаря от kaikki.org (2,9 ГБ) лежит в ~/.words-ex/cache, в репозиторий
// не попадает. Файл английских статей kaikki помечен устаревшим, поэтому берём сырой дамп
// всех языков и отсеиваем статьи сами.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { finished } from "node:stream/promises";
import { constants, createGunzip, gzipSync } from "node:zlib";
import {
	DICT_LANGS,
	type DictBundle,
	type DictMeta,
} from "../../src/core/dictionary.ts";
import type { LangCode } from "../../src/core/languages.ts";
import { createCollector, type WiktEntry } from "./build.ts";
import { createLangCollector, type LangStats } from "./langs.ts";

const URL = "https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz";
const CACHE = join(homedir(), ".words-ex/cache");
const DUMP = join(CACHE, "raw-wiktextract-data.jsonl.gz");
const OUT = "public/dictionary.json.gz";
const META = "public/dictionary.meta.json";
const LANG_DIR = "public/dictionaries";
/** Бюджет (DECISIONS п. 271): язык — не больше 8 МБ gzip, все словари с английским — 85 МБ (п. 290). */
const MAX_LANG_BYTES = 8 * 1024 * 1024;
const MAX_ALL_BYTES = 85 * 1024 * 1024;

const onlyArg = process.argv.indexOf("--only");
const ONLY = onlyArg > 0 ? process.argv[onlyArg + 1]?.split(",") : undefined;
const LANGS = ONLY
	? DICT_LANGS.filter((lang) => ONLY.includes(lang))
	: DICT_LANGS;
const WITH_ENGLISH = !ONLY;
// Код статьи в дампе: хорватский лежит под `sh`. Строки без нужного кода не разбираем.
const CODES = [...LANGS.map((lang) => (lang === "hr" ? "sh" : lang)), "en"];
const WANTED = new RegExp(`"lang_code": "(?:${CODES.join("|")})"`);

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
	const english = createCollector();
	const langs = createLangCollector(LANGS);
	const lines = createInterface({
		input: createReadStream(DUMP).pipe(createGunzip()),
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	let read = 0;
	let parsed = 0;
	for await (const line of lines) {
		if (++read % 1_000_000 === 0)
			console.info(
				`  ${read / 1_000_000} млн строк, ${seconds()}, память ${mb(process.memoryUsage().rss)}`,
			);
		// Дешёвый отсев до JSON.parse: статьи других языков не нужны.
		if (!WANTED.test(line)) continue;
		const entry = JSON.parse(line) as WiktEntry;
		parsed++;
		if (WITH_ENGLISH && entry.lang_code === "en") english.add(entry);
		langs.add(entry);
	}
	console.info(`Строк ${read}, разобрано ${parsed}`);
	return { english: WITH_ENGLISH ? english.finish() : null, langs };
}

/**
 * Пишет словарь и его `.meta.json`; вернёт meta. Та же версия, что уже лежит, — файлы не трогает:
 * дата сборки остаётся прежней, git не видит изменений.
 */
async function write(file: string, metaFile: string, bundle: DictBundle) {
	const json = JSON.stringify(bundle);
	const gz = gzipSync(json, { level: constants.Z_BEST_COMPRESSION });
	const version = createHash("sha256").update(gz).digest("hex").slice(0, 12);
	const old = existsSync(metaFile)
		? (JSON.parse(await readFile(metaFile, "utf8")) as DictMeta)
		: undefined;
	if (old?.version === version && existsSync(file))
		return { meta: old, raw: Buffer.byteLength(json), same: true };
	const meta: DictMeta = {
		version,
		built: new Date().toISOString().slice(0, 10),
		lemmas: Object.keys(bundle.lemmas).length,
		forms: Object.keys(bundle.forms).length,
		bytes: gz.length,
	};
	await rm(file, { force: true });
	await writeFile(file, gz);
	await writeFile(metaFile, `${JSON.stringify(meta, null, "\t")}\n`);
	return { meta, raw: Buffer.byteLength(json), same: false };
}

await download();
const { english, langs } = await collect();
await mkdir(LANG_DIR, { recursive: true });
let total = 0;
if (english) {
	const { meta, raw, same } = await write(OUT, META, english);
	total += meta.bytes;
	console.info(
		`${OUT} — ${mb(meta.bytes)} сжатый, ${mb(raw)} внутри; лемм ${meta.lemmas}, форм ${meta.forms}, версия ${meta.version}${same ? " (прежняя)" : ""}`,
	);
} else total += (await stat(OUT)).size;

const pct = (x: number) => `${Math.round(x * 100)} %`;
const rows: string[] = ["язык\tлемм\tформ\tIPA\tru\tрод\tgzip"];
const over: string[] = [];
// Языки по одному: собранный словарь сразу пишется и отпускается, память не копится.
for (const [lang, { bundle, stats }] of langs.finish()) {
	const { meta } = await write(
		join(LANG_DIR, `${lang}.json.gz`),
		join(LANG_DIR, `${lang}.meta.json`),
		bundle,
	);
	total += meta.bytes;
	rows.push(row(lang, stats, meta.bytes));
	if (meta.bytes > MAX_LANG_BYTES) over.push(`${lang} ${mb(meta.bytes)}`);
}
if (ONLY)
	for (const lang of DICT_LANGS.filter((l) => !LANGS.includes(l))) {
		const file = join(LANG_DIR, `${lang}.json.gz`);
		if (existsSync(file)) total += (await stat(file)).size;
	}
console.info(rows.join("\n"));
console.info(`Готово за ${seconds()}: всего ${mb(total)}`);
if (over.length || total > MAX_ALL_BYTES) {
	console.error(
		`Сверх бюджета (8 МБ на язык, 85 МБ всего): ${[...over, `всего ${mb(total)}`].join(", ")}`,
	);
	process.exitCode = 1;
}

function row(lang: LangCode, s: LangStats, bytes: number) {
	return [
		lang,
		s.lemmas,
		s.forms,
		pct(s.ipa),
		pct(s.ru),
		pct(s.gender),
		mb(bytes),
	].join("\t");
}
