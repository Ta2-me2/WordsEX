import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";

// Каталог строк интерфейса (этап 30a, DECISIONS п. 296). `npm run i18n` собирает
// `public/locales/en.json` из вызовов `t("…")` и `plural(n, "…", "…")` в `src` и сверяет с ним
// каталоги других языков. Те же функции проверяет `tests/unit/i18n-catalog.test.ts`.

export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Entry = string | PluralForms;
export type Catalog = Record<string, Entry>;

export const LOCALES_DIR = "public/locales";

/** `_locales` Chrome (30b): название, описание и команда в манифесте — на языке браузера. */
export const CHROME_LOCALES_DIR = "public/_locales";

/**
 * Название в магазине и в списке расширений (п. 318): имя «Words EX» не переводится, пояснение после
 * него — на языке браузера. Ключ — папка `_locales`.
 */
export const EXT_NAMES: Record<string, string> = JSON.parse(
	readFileSync("store/names.json", "utf8"),
);

/**
 * Строки манифеста (30b): в `src` их нет, но переводить их нужно — для `_locales` и карточки
 * Chrome Web Store (этап 31). Ключ — имя сообщения `__MSG_…__` в `wxt.config.ts`.
 */
export const MANIFEST_STRINGS = {
	extDescription:
		"Learn a language from YouTube and Netflix by ear: subtitles stay hidden until you need them. 31 languages, free, no account.",
	collectAudio: "Collect phrase audio for Words",
} as const;

/** Каталог португальского один (бразильский), а описание для Португалии — своё (п. 317). */
const FOLDER_STRINGS: Record<string, Record<string, string>> = {
	pt_PT: {
		extDescription:
			"Aprenda uma língua de ouvido com YouTube e Netflix: as legendas ficam escondidas até precisar delas. 31 línguas, grátis.",
	},
};

/**
 * Коды `_locales`, которые знают Chrome и Chrome Web Store
 * (developer.chrome.com/docs/extensions/reference/api/i18n, «Locales»). Папку с другим кодом Chrome
 * пропускает, а магазин не показывает язык (этап 31, DECISIONS п. 302).
 */
export const CHROME_LOCALES = [
	"ar",
	"am",
	"bg",
	"bn",
	"ca",
	"cs",
	"da",
	"de",
	"el",
	"en",
	"en_AU",
	"en_GB",
	"en_US",
	"es",
	"es_419",
	"et",
	"fa",
	"fi",
	"fil",
	"fr",
	"gu",
	"he",
	"hi",
	"hr",
	"hu",
	"id",
	"it",
	"ja",
	"kn",
	"ko",
	"lt",
	"lv",
	"ml",
	"mr",
	"ms",
	"nl",
	"no",
	"pl",
	"pt_BR",
	"pt_PT",
	"ro",
	"ru",
	"sk",
	"sl",
	"sr",
	"sv",
	"sw",
	"ta",
	"te",
	"th",
	"tr",
	"uk",
	"vi",
	"zh_CN",
	"zh_TW",
] as const;

/**
 * Папки `_locales` языка Words — только коды из `CHROME_LOCALES`: `pt` → pt_BR и pt_PT, `zh`
 * (упрощённое письмо) → zh_CN, `nb` → `no`. У `ka` и `kk` кода нет — папки нет, название в
 * `chrome://extensions` английское; интерфейс — из своих каталогов (п. 302, вместо п. 265).
 */
export function chromeLocaleDirs(lang: string): string[] {
	const dirs: Record<string, string[]> = {
		pt: ["pt_BR", "pt_PT"],
		zh: ["zh_CN"],
		nb: ["no"],
	};
	const out = dirs[lang] ?? [lang];
	return out.filter((dir) =>
		(CHROME_LOCALES as readonly string[]).includes(dir),
	);
}

const STRING = String.raw`"((?:[^"\\\n]|\\.)*)"`;
const T_CALL = new RegExp(String.raw`(?<![\w$.])t\(\s*${STRING}`, "g");
const PLURAL_CALL = new RegExp(
	String.raw`(?<![\w$.])plural\(\s*[^,"()]+(?:\([^()]*\))?[^,"()]*,\s*${STRING}\s*,\s*${STRING}`,
	"g",
);
const ANY_T = /(?<![\w$.])t\(/g;
const ANY_PLURAL = /(?<![\w$.])plural\(/g;
// Определения в `core/i18n.ts` — не вызовы.
const DEFINITIONS = /function (t|plural)\(/g;

const unquote = (raw: string): string => JSON.parse(`"${raw}"`);

/** Английский текст ключа: без контекста после `|`. */
export const englishOf = (key: string): string => {
	const bar = key.indexOf("|");
	return bar < 0 ? key : key.slice(0, bar);
};

/** Строки без комментариев: `t(` в документации — не вызов. */
const code = (text: string): string =>
	text
		.split("\n")
		.filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
		.join("\n")
		.replace(DEFINITIONS, "");

export interface SourceFile {
	path: string;
	text: string;
}

export function sourceFiles(dir = "src"): SourceFile[] {
	const out: SourceFile[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...sourceFiles(path));
		else if (/\.tsx?$/.test(entry.name))
			out.push({ path, text: readFileSync(path, "utf8") });
	}
	return out;
}

export interface Extracted {
	catalog: Catalog;
	/** Вызовы, у которых ключ не литерал: сборщик их не видит. */
	problems: string[];
}

/** Английский каталог из кода: ключ → строка; у `plural` — формы `one` и `other`. */
export function extract(files: SourceFile[]): Extracted {
	const catalog: Catalog = {};
	const problems: string[] = [];
	const put = (key: string, entry: Entry, where: string) => {
		const old = catalog[key];
		if (old !== undefined && JSON.stringify(old) !== JSON.stringify(entry))
			problems.push(`${where}: ключ «${key}» уже есть с другими формами`);
		catalog[key] = entry;
	};
	for (const file of files) {
		const text = code(file.text);
		let found = 0;
		for (const m of text.matchAll(T_CALL)) {
			const key = unquote(m[1] ?? "");
			put(key, englishOf(key), file.path);
			found++;
		}
		let foundPlural = 0;
		for (const m of text.matchAll(PLURAL_CALL)) {
			const one = unquote(m[1] ?? "");
			const other = unquote(m[2] ?? "");
			put(other, { one: englishOf(one), other: englishOf(other) }, file.path);
			foundPlural++;
		}
		const calls = text.match(ANY_T)?.length ?? 0;
		const plurals = text.match(ANY_PLURAL)?.length ?? 0;
		if (calls !== found)
			problems.push(
				`${file.path}: t( — ${calls}, с ключом-литералом — ${found}: первый аргумент t — строка в двойных кавычках`,
			);
		if (plurals !== foundPlural)
			problems.push(
				`${file.path}: plural( — ${plurals}, с формами-литералами — ${foundPlural}`,
			);
	}
	for (const text of Object.values(MANIFEST_STRINGS))
		put(text, text, "MANIFEST_STRINGS");
	return { catalog: sortKeys(catalog), problems };
}

export const sortKeys = (catalog: Catalog): Catalog =>
	Object.fromEntries(
		Object.keys(catalog)
			.sort()
			.map((key) => [key, catalog[key] as Entry]),
	);

const placeholders = (text: string): string =>
	[...text.matchAll(/\{(\w+)\}/g)]
		.map((m) => m[1])
		.sort()
		.join(",");

/**
 * Подстановки текста. `{lower}` — то же имя, что `{name}` или `{pair}`, но как его пишут посреди
 * фразы («немецкий»): перевод берёт любую из двух.
 */
const placeholderSet = (text: string, wanted?: Set<string>): Set<string> => {
	const names = new Set(
		[...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? ""),
	);
	if (wanted && names.delete("lower"))
		for (const alt of ["name", "pair"]) if (wanted.has(alt)) names.add(alt);
	return names;
};

/** Ошибки каталога языка `lang` против английского: дыры, лишнее, подстановки, формы. */
export function checkCatalog(
	en: Catalog,
	catalog: Catalog,
	lang: string,
): string[] {
	const problems: string[] = [];
	const categories = new Intl.PluralRules(lang).resolvedOptions()
		.pluralCategories as Intl.LDMLPluralRule[];
	for (const [key, source] of Object.entries(en)) {
		const entry = catalog[key];
		if (entry === undefined) {
			problems.push(`${lang}: нет «${key}»`);
			continue;
		}
		const wanted = new Set([...placeholderSet(key)].filter((n) => n !== "n"));
		const texts =
			typeof source === "string"
				? typeof entry === "string"
					? [entry]
					: null
				: typeof entry === "object"
					? categories.map((c) => entry[c])
					: null;
		if (!texts) {
			problems.push(
				`${lang}: «${key}» — ${typeof source === "string" ? "нужна строка" : "нужны формы множественного числа"}`,
			);
			continue;
		}
		texts.forEach((text, i) => {
			const label =
				typeof source === "string" ? key : `${key} [${categories[i]}]`;
			if (text === undefined || !text.trim()) {
				problems.push(`${lang}: «${label}» — пусто`);
				return;
			}
			const got = new Set(
				[...placeholderSet(text, wanted)].filter((n) => n !== "n"),
			);
			const missing = [...wanted].filter((name) => !got.has(name));
			const extra = [...got].filter((name) => !wanted.has(name));
			if (missing.length || extra.length)
				problems.push(
					`${lang}: «${label}» — подстановки ${placeholders(text) || "(нет)"}, нужны ${placeholders(key) || "(нет)"}`,
				);
		});
	}
	for (const key of Object.keys(catalog))
		if (!(key in en)) problems.push(`${lang}: лишний ключ «${key}»`);
	return problems;
}

export const readCatalog = (lang: string, dir = LOCALES_DIR): Catalog =>
	JSON.parse(readFileSync(join(dir, `${lang}.json`), "utf8"));

export const catalogLangs = (dir = LOCALES_DIR): string[] =>
	readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.map((name) => name.slice(0, -5))
		.sort();

type Messages = Record<string, { message: string }>;

/** `messages.json` языка: перевод из каталога, нет — английский (Chrome сам откатится к `en`). */
export function chromeMessages(catalog: Catalog | null): Messages {
	const out: Messages = {};
	for (const [name, english] of Object.entries(MANIFEST_STRINGS)) {
		const entry = catalog?.[english];
		out[name] = { message: typeof entry === "string" ? entry : english };
	}
	return out;
}

const named = (dir: string, messages: Messages): Messages => ({
	extName: { message: EXT_NAMES[dir] ?? EXT_NAMES.en ?? "Words EX" },
	...messages,
});

/** Все папки `_locales`: английская и по одной на каталог языка. */
export function chromeLocales(): Record<string, Messages> {
	const out: Record<string, Messages> = {
		en: named("en", chromeMessages(null)),
	};
	for (const lang of catalogLangs()) {
		if (lang === "en") continue;
		const messages = chromeMessages(readCatalog(lang));
		for (const dir of chromeLocaleDirs(lang)) {
			out[dir] = named(dir, messages);
			for (const [name, message] of Object.entries(FOLDER_STRINGS[dir] ?? {}))
				out[dir][name] = { message };
		}
	}
	return out;
}

const json = (value: unknown) => `${JSON.stringify(value, null, "\t")}\n`;

function writeChromeLocales() {
	rmSync(CHROME_LOCALES_DIR, { recursive: true, force: true });
	for (const [dir, messages] of Object.entries(chromeLocales())) {
		mkdirSync(join(CHROME_LOCALES_DIR, dir), { recursive: true });
		writeFileSync(
			join(CHROME_LOCALES_DIR, dir, "messages.json"),
			json(messages),
		);
	}
}

const write = (lang: string, catalog: Catalog) =>
	writeFileSync(
		join(LOCALES_DIR, `${lang}.json`),
		`${JSON.stringify(catalog, null, "\t")}\n`,
	);

if (import.meta.main) {
	const { catalog: en, problems } = extract(sourceFiles());
	write("en", en);
	const prune = process.argv.includes("--prune");
	for (const lang of catalogLangs()) {
		if (lang === "en") continue;
		const catalog = readCatalog(lang);
		if (prune) {
			for (const key of Object.keys(catalog))
				if (!(key in en)) delete catalog[key];
			write(lang, sortKeys(catalog));
		}
		problems.push(...checkCatalog(en, catalog, lang));
	}
	writeChromeLocales();
	console.log(
		`${relative(".", join(LOCALES_DIR, "en.json"))}: ${Object.keys(en).length} ключей; _locales: ${Object.keys(chromeLocales()).join(", ")}`,
	);
	for (const p of problems) console.log(`  ${p}`);
	if (problems.length) process.exitCode = 1;
}
