// Спайк Я0b: Викисловарь (kaikki) по 31 языку Words. node --max-old-space-size=12000 tools/lang-spike/kaikki.ts [--edition ru]
// Без `--edition` — английское издание, тот же дамп, что у `npm run dictionary`
// (~/.words-ex/cache/raw-wiktextract-data.jsonl.gz); с ним — издание из ~/.words-ex/cache/kaikki-editions
// (значения на языке издания). Итог — ~/.words-ex/cache/lang-spike/kaikki[-ru].json (статистика) и
// kaikki[-ru]/<язык>.json.gz (прототипы словарей).
import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { constants, createGunzip, gzipSync } from "node:zlib";
import { WORDS_LANGS } from "./chrome-summary.ts";
import { createKaikkiStats, type SpikeEntry } from "./kaikki-summary.ts";

const at = process.argv.indexOf("--edition");
const EDITION = at > 0 ? process.argv[at + 1] : undefined;
const DUMP = EDITION
	? join(
			homedir(),
			`.words-ex/cache/kaikki-editions/${EDITION}-extract.jsonl.gz`,
		)
	: join(homedir(), ".words-ex/cache/raw-wiktextract-data.jsonl.gz");
const NAME = EDITION ? `kaikki-${EDITION}` : "kaikki";
const OUT = join(homedir(), ".words-ex/cache/lang-spike");
const started = Date.now();

const stats = createKaikkiStats(WORDS_LANGS);
const lines = createInterface({
	input: createReadStream(DUMP).pipe(createGunzip()),
	crlfDelay: Number.POSITIVE_INFINITY,
});
let read = 0;
for await (const line of lines) {
	if (++read % 1_000_000 === 0)
		console.info(
			`  ${read / 1_000_000} млн строк, ${Math.round((Date.now() - started) / 1000)} с`,
		);
	stats.add(JSON.parse(line) as SpikeEntry);
}
const { stats: byLang, bundles } = stats.finish();
await mkdir(join(OUT, NAME), { recursive: true });
for (const [lang, bundle] of Object.entries(bundles)) {
	const gz = gzipSync(JSON.stringify(bundle), {
		level: constants.Z_BEST_COMPRESSION,
	});
	await writeFile(join(OUT, NAME, `${lang}.json.gz`), gz);
	const s = byLang[lang];
	if (s) s.gzBytes = gz.length;
}
await writeFile(join(OUT, `${NAME}.json`), JSON.stringify(byLang, null, "\t"));

const pct = (x: number) => `${Math.round(x * 100)} %`;
console.info("язык\tстатей\tлемм\tформ\tIPA\tзначений\tru через en\tgzip");
for (const [lang, s] of Object.entries(byLang))
	console.info(
		[
			lang,
			s.entries,
			s.lemmas,
			s.forms,
			pct(s.ipa),
			s.glosses,
			pct(s.pivotRu),
			s.gzBytes
				? `${(s.gzBytes / 1024 / 1024).toFixed(1)} МБ`
				: "— (форм больше 3 млн)",
		].join("\t"),
	);
console.info(`строк ${read}, ${Math.round((Date.now() - started) / 1000)} с`);
