import { CHROME_LOCALES } from "./i18n.ts";

/**
 * Проверка пакета для Chrome Web Store (этап 31, DECISIONS п. 302): чистая функция над файлами
 * архива. Пустой список — пакет годен. Лимиты — из документации магазина: описание ≤ 132,
 * название ≤ 75; поле `key` при первой загрузке магазин отклоняет.
 */
export type StoreFiles = ReadonlyMap<string, Uint8Array>;

export const NAME_MAX = 75;
export const DESCRIPTION_MAX = 132;
/** Dev-страницы и пробы — только в `npm run dev` и сборке E2E (п. 295). */
export const DEV_PAGES = [
	"compare",
	"dictionary-coverage",
	"web-probe",
] as const;

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function readJson(files: StoreFiles, path: string): unknown {
	const bytes = files.get(path);
	if (!bytes) return undefined;
	try {
		return JSON.parse(text(bytes));
	} catch {
		return null;
	}
}

type Messages = Record<string, { message?: string }>;

/** Подставить `__MSG_имя__` из `messages.json` языка; нет — из `default_locale`. */
function resolveMessage(
	value: unknown,
	messages: Messages | undefined,
	fallback: Messages | undefined,
): string | undefined {
	if (typeof value !== "string") return undefined;
	const key = /^__MSG_(\w+)__$/.exec(value)?.[1];
	if (!key) return value;
	return messages?.[key]?.message ?? fallback?.[key]?.message;
}

export function checkStorePackage(files: StoreFiles): string[] {
	const problems: string[] = [];
	const manifest = readJson(files, "manifest.json") as Record<
		string,
		unknown
	> | null;
	if (!manifest) return ["manifest.json нет в корне архива или он не JSON"];

	if ("key" in manifest)
		problems.push("в манифесте есть key — магазин его не принимает");
	const version = manifest.version;
	if (typeof version !== "string" || !/^\d+(\.\d+){0,3}$/.test(version))
		problems.push(`версия «${String(version)}» — не 1–4 числа через точку`);
	const icons = manifest.icons as Record<string, string> | undefined;
	if (!icons?.["128"] || !files.has(icons["128"]))
		problems.push("нет значка 128×128");

	const locales = new Set<string>();
	for (const path of files.keys()) {
		const locale = /^_locales\/([^/]+)\/messages\.json$/.exec(path)?.[1];
		if (locale) locales.add(locale);
	}
	const defaultLocale = manifest.default_locale;
	if (locales.size > 0 && typeof defaultLocale !== "string")
		problems.push("есть _locales, но нет default_locale");
	const fallback =
		typeof defaultLocale === "string"
			? (readJson(files, `_locales/${defaultLocale}/messages.json`) as
					| Messages
					| undefined)
			: undefined;
	const known = CHROME_LOCALES as readonly string[];
	for (const locale of [...locales].sort()) {
		if (!known.includes(locale))
			problems.push(`_locales/${locale} — такого кода нет у Chrome`);
		const messages = readJson(
			files,
			`_locales/${locale}/messages.json`,
		) as Messages | null;
		if (!messages) {
			problems.push(`_locales/${locale}/messages.json — не JSON`);
			continue;
		}
		const name = resolveMessage(manifest.name, messages, fallback);
		const description = resolveMessage(
			manifest.description,
			messages,
			fallback,
		);
		if (!name) problems.push(`${locale}: нет названия`);
		else if ([...name].length > NAME_MAX)
			problems.push(`${locale}: название длиннее ${NAME_MAX}`);
		if (description && [...description].length > DESCRIPTION_MAX)
			problems.push(`${locale}: описание длиннее ${DESCRIPTION_MAX}`);
	}
	if (locales.size === 0) {
		const name = resolveMessage(manifest.name, undefined, undefined);
		if (!name || name.startsWith("__MSG_")) problems.push("нет названия");
	}

	for (const path of files.keys()) {
		const base = (path.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
		const page = DEV_PAGES.find((p) => base === p || base.startsWith(`${p}-`));
		if (page) problems.push(`dev-страница ${page} в архиве: ${path}`);
		if (path.endsWith(".js")) {
			const source = text(files.get(path) as Uint8Array);
			if (/(?<![\w$.])eval\(|new Function\(/.test(source))
				problems.push(`${path}: eval или new Function — магазин запрещает`);
		}
	}
	return problems;
}
